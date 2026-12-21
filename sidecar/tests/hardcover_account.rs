//! Account isolation journeys (exoshelf-8sfi.1): the device binding, the
//! verified identity, the hold states, and the one-time legacy ownership
//! prompt, all through the JSON-RPC line. No network anywhere.

mod support;

use serde_json::json;
use support::*;

const PROVIDER: &str = "hardcover";

async fn hold_of(env: &Env) -> String {
    let status = env.call("hardcover_status", json!({})).await;
    status["writeHold"].as_str().expect("writeHold").to_string()
}

async fn binding_of(env: &Env) -> Option<i64> {
    let status = env.call("hardcover_status", json!({})).await;
    status["accountId"].as_i64()
}

async fn verified_of(env: &Env) -> Option<i64> {
    let status = env.call("hardcover_status", json!({})).await;
    status["verifiedAccountId"].as_i64()
}

/// A cached entry is visible only to the account it belongs to, and a
/// different account's display writes never touch the owner's row.
#[tokio::test(flavor = "multi_thread")]
async fn cached_entries_are_scoped_to_their_account() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    env.set_verified_account(Some(101)).await;
    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER,
                "rating": 4.5, "status": "reading", "userBookId": 9001,
                "removedOnSite": true }),
    )
    .await;

    let owner_view = env.state_of(&uid).await;
    assert_eq!(owner_view["userBook"]["rating"], json!(4.5));
    assert_eq!(owner_view["userBook"]["removedOnSite"], json!(true));

    // The identity cannot be verified: nothing cached is trusted.
    env.set_verified_account(None).await;
    assert_eq!(env.state_of(&uid).await["userBook"], json!(null));

    // A different verified account sees nothing of account 101.
    env.set_verified_account(Some(202)).await;
    let stranger_view = env.state_of(&uid).await;
    assert_eq!(stranger_view["userBook"], json!(null));
    assert_eq!(
        stranger_view["match"]["editionId"],
        json!(11),
        "the book-level match stays shared"
    );

    // The stranger's own display write lands under their account.
    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER, "rating": 3.0 }),
    )
    .await;
    assert_eq!(env.state_of(&uid).await["userBook"]["rating"], json!(3.0));

    // The owner returns: their entry, including the removal marker, is intact.
    env.set_verified_account(Some(101)).await;
    let returned = env.state_of(&uid).await;
    assert_eq!(returned["userBook"]["rating"], json!(4.5));
    assert_eq!(returned["userBook"]["userBookId"], json!(9001));
    assert_eq!(
        returned["userBook"]["removedOnSite"],
        json!(true),
        "the stranger's writes never touched the owner's marker"
    );

    let rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM provider_user_book_cache WHERE book_uid = ?1")
            .bind(&uid)
            .fetch_one(&env.pool)
            .await
            .unwrap();
    assert_eq!(rows, 2, "both accounts keep their own row");
}

/// A sign-out whose cache clear failed leaves the owner's rows in the table;
/// the next account still sees nothing of them, and the owner's rows survive
/// that account's writes (exoshelf-8sfi.1).
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_cleanup_leaves_the_next_account_blind_to_the_old_rows() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    env.set_verified_account(Some(101)).await;
    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER,
                "rating": 4.5, "status": "reading", "userBookId": 9001 }),
    )
    .await;

    env.set_verified_account(None).await;
    env.set_verified_account(Some(202)).await;
    assert_eq!(env.state_of(&uid).await["userBook"], json!(null));
    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER, "rating": 2.0 }),
    )
    .await;
    assert_eq!(env.state_of(&uid).await["userBook"]["rating"], json!(2.0));

    env.set_verified_account(Some(101)).await;
    let owner = env.state_of(&uid).await;
    assert_eq!(owner["userBook"]["rating"], json!(4.5));
    assert_eq!(owner["userBook"]["userBookId"], json!(9001));
}

/// An unverified session writes no cached entry at all: the write is
/// refused, so nothing can ever be stamped with a wrong owner.
#[tokio::test(flavor = "multi_thread")]
async fn unverified_sessions_write_no_cached_entry() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    let refused = env
        .call_err(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "rating": 4.0 }),
        )
        .await;
    assert_eq!(
        refused["code"],
        json!(-32000),
        "the cache write is refused without a verified account"
    );

    assert_eq!(env.state_of(&uid).await["userBook"], json!(null));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM provider_user_book_cache")
        .fetch_one(&env.pool)
        .await
        .unwrap();
    assert_eq!(rows, 0, "nothing was written without a verified account");
}

/// The hold states: unverified, legacy prompt, decline, different account,
/// and the owner's clean state — plus the binding surviving sign-out.
#[tokio::test(flavor = "multi_thread")]
async fn hold_states_follow_binding_and_verification() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    assert_eq!(hold_of(&env).await, "unverified");

    // A verified account with nothing held and no binding: transient unbound.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 101 }),
    )
    .await;
    assert_eq!(verified_of(&env).await, Some(101));
    assert_eq!(hold_of(&env).await, "unbound");

    let bound = env.call("hardcover_confirm_account", json!({})).await;
    assert_eq!(bound["accountId"], json!(101));
    assert_eq!(bound["writeHold"], json!("none"));
    assert_eq!(binding_of(&env).await, Some(101));

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "other", "accountId": 202 }),
    )
    .await;
    assert_eq!(hold_of(&env).await, "different_account");

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": false, "username": null, "error": null, "accountId": null }),
    )
    .await;
    assert_eq!(verified_of(&env).await, None);
    assert_eq!(binding_of(&env).await, Some(101));
    assert_eq!(hold_of(&env).await, "unverified");

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 101 }),
    )
    .await;
    assert_eq!(hold_of(&env).await, "none");
}

/// A legacy install (held work, no binding) prompts once: confirm adopts the
/// held entries and drains the hold; decline leaves everything held forever.
#[tokio::test(flavor = "multi_thread")]
async fn legacy_prompt_binds_once_and_decline_holds_forever() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    // Held work from an unaccounted earlier install: no owning account, no binding.
    sqlx::query(
        "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) \
         VALUES (?1, ?2, 0, ?3)",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .bind(r#"{"rating":4.0,"status":"reading"}"#)
    .execute(&env.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) \
         VALUES (?1, ?2, 42.0, '2026-01-01T00:00:00.000Z')",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .execute(&env.pool)
    .await
    .unwrap();

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 303 }),
    )
    .await;
    assert_eq!(
        hold_of(&env).await,
        "legacy_pending",
        "held work without an owner asks exactly once"
    );
    assert_eq!(
        env.state_of(&uid).await["userBook"],
        json!(null),
        "the held entry stays invisible until the owner confirms"
    );

    let confirmed = env.call("hardcover_confirm_account", json!({})).await;
    assert_eq!(confirmed["accountId"], json!(303));
    assert_eq!(confirmed["writeHold"], json!("none"));
    let adopted = env.state_of(&uid).await;
    assert_eq!(
        adopted["userBook"]["rating"],
        json!(4.0),
        "confirming adopts the held entry under the signed-in account"
    );
    let unowned: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM provider_user_book_cache WHERE account_id = 0")
            .fetch_one(&env.pool)
            .await
            .unwrap();
    assert_eq!(unowned, 0, "no unowned rows remain after adoption");
}

/// The decline branch: the held work stays held and is never assigned.
#[tokio::test(flavor = "multi_thread")]
async fn declining_the_prompt_holds_the_work_without_binding() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    sqlx::query(
        "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) \
         VALUES (?1, ?2, 0, ?3)",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .bind(r#"{"rating":4.0,"status":"reading"}"#)
    .execute(&env.pool)
    .await
    .unwrap();

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 303 }),
    )
    .await;
    assert_eq!(hold_of(&env).await, "legacy_pending");

    let declined = env.call("hardcover_decline_account", json!({})).await;
    assert_eq!(declined["writeHold"], json!("legacy_declined"));
    assert_eq!(binding_of(&env).await, None, "declining never binds");

    // The next session is held the same way: the prompt is consumed.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": false, "username": null, "error": null, "accountId": null }),
    )
    .await;
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 303 }),
    )
    .await;
    assert_eq!(hold_of(&env).await, "legacy_declined");
    assert_eq!(
        env.state_of(&uid).await["userBook"],
        json!(null),
        "the held entry is never shown or sent"
    );

    // A held-only-pending install (queued turn, no cached entry) also prompts.
    let (fresh, fresh_uid) = linked_env().await;
    fresh.set_match(&fresh_uid, 11, false).await;
    sqlx::query(
        "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) \
         VALUES (?1, ?2, 10.0, '2026-01-01T00:00:00.000Z')",
    )
    .bind(&fresh_uid)
    .bind(PROVIDER)
    .execute(&fresh.pool)
    .await
    .unwrap();
    fresh
        .call(
            "hardcover_set_session",
            json!({ "signedIn": true, "username": "reader", "accountId": 404 }),
        )
        .await;
    assert_eq!(hold_of(&fresh).await, "legacy_pending");
}

/// A queued page turn belongs to the bound account: the row survives an
/// account switch and sign-out untouched, so only its owner can ever send it
/// (the sending gate itself lives in Electron main).
#[tokio::test(flavor = "multi_thread")]
async fn the_held_queue_survives_an_account_switch() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    sqlx::query(
        "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) \
         VALUES (?1, ?2, 55.0, '2026-01-01T00:00:00.000Z')",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .execute(&env.pool)
    .await
    .unwrap();
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 101 }),
    )
    .await;
    env.call("hardcover_confirm_account", json!({})).await;

    // Account 202 signs in; the row must not move or change.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "other", "accountId": 202 }),
    )
    .await;
    let pending = env
        .call(
            "get_pending_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    assert_eq!(
        pending,
        json!({"bookUid": uid, "provider": PROVIDER, "progressPercent": 55.0,
               "queuedAt": "2026-01-01T00:00:00.000Z"}),
        "the queued turn is intact under the stranger's session"
    );

    // Sign-out, then the owner returns: the turn is exactly where they left it.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": false, "username": null, "error": null, "accountId": null }),
    )
    .await;
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 101 }),
    )
    .await;
    assert_eq!(
        hold_of(&env).await,
        "none",
        "the owner's continuity resumes"
    );
    let after = env
        .call(
            "get_pending_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    assert_eq!(
        after["queuedAt"],
        json!("2026-01-01T00:00:00.000Z"),
        "the owner's turn survived the whole switch"
    );
}
