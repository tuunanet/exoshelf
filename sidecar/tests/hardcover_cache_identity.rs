mod support;

use serde_json::json;
use support::*;

#[tokio::test(flavor = "multi_thread")]
async fn cache_write_stamps_identity_without_laundering_legacy_fields() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.set_verified_account(Some(101)).await;
    sqlx::query(
        "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) \
         VALUES (?1, ?2, 101, ?3)",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .bind(r#"{"status":"paused","rating":4.5,"removedOnSite":true}"#)
    .execute(&env.pool)
    .await
    .unwrap();

    let patched = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "progressPages": 42 }),
        )
        .await;

    assert_eq!(patched["userBook"]["hardcoverBookId"], json!(777));
    assert_eq!(patched["userBook"]["progressPages"], json!(42));
    assert_eq!(patched["userBook"]["status"], json!(null));
    assert_eq!(patched["userBook"]["rating"], json!(null));
    assert_eq!(patched["userBook"]["removedOnSite"], json!(false));

    env.call(
        "set_provider_match_edition",
        json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 22 }),
    )
    .await;
    let merged = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "status": "reading" }),
        )
        .await;
    assert_eq!(merged["userBook"]["hardcoverBookId"], json!(777));
    assert_eq!(merged["userBook"]["status"], json!("reading"));
    assert_eq!(merged["userBook"]["progressPages"], json!(42));
}

#[tokio::test(flavor = "multi_thread")]
async fn repointing_remote_book_clears_every_account_cache_row() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    for account_id in [101, 202] {
        env.set_verified_account(Some(account_id)).await;
        env.call(
            "set_provider_match_user_book",
            json!({
                "bookUid": uid,
                "provider": PROVIDER,
                "status": "reading",
                "removedOnSite": true,
            }),
        )
        .await;
    }
    let before: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_user_book_cache WHERE book_uid = ?1 AND provider = ?2",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .fetch_one(&env.pool)
    .await
    .unwrap();
    assert_eq!(before, 2);

    env.link_remote(&uid, "778").await;

    let after: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_user_book_cache WHERE book_uid = ?1 AND provider = ?2",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .fetch_one(&env.pool)
    .await
    .unwrap();
    assert_eq!(after, 0, "book A status and removal cannot follow book B");
}

#[tokio::test(flavor = "multi_thread")]
async fn stale_cache_write_is_refused_for_a_repointed_book() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.set_verified_account(Some(101)).await;
    env.link_remote(&uid, "778").await;
    let mut new_facts = facts();
    new_facts["hardcoverBookId"] = json!(778);
    env.call(
        "set_provider_match",
        json!({
            "bookUid": uid,
            "provider": PROVIDER,
            "editionId": 11,
            "facts": new_facts,
        }),
    )
    .await;

    let refused = env
        .call_err(
            "set_provider_match_user_book",
            json!({
                "bookUid": uid,
                "provider": PROVIDER,
                "hardcoverBookId": 777,
                "status": "paused",
                "userBookId": 9001,
                "removedOnSite": true,
            }),
        )
        .await;
    assert!(refused["message"].is_string(), "{refused}");
    assert_eq!(
        env.state_of(&uid).await["userBook"],
        json!(null),
        "book A's delayed response never stamps book B"
    );

    let stored = env
        .call(
            "set_provider_match_user_book",
            json!({
                "bookUid": uid,
                "provider": PROVIDER,
                "hardcoverBookId": 778,
                "status": "reading",
            }),
        )
        .await;
    assert_eq!(stored["userBook"]["hardcoverBookId"], json!(778));
    assert_eq!(stored["userBook"]["status"], json!("reading"));
}

#[tokio::test(flavor = "multi_thread")]
async fn cache_write_fails_closed_when_link_and_match_disagree() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.set_verified_account(Some(101)).await;
    env.link_remote(&uid, "778").await;

    let refused = env
        .call_err(
            "set_provider_match_user_book",
            json!({
                "bookUid": uid,
                "provider": PROVIDER,
                "hardcoverBookId": 777,
                "status": "paused",
                "removedOnSite": true,
            }),
        )
        .await;
    assert!(refused["message"].is_string(), "{refused}");
    assert_eq!(
        env.state_of(&uid).await["userBook"],
        json!(null),
        "an unprovable book identity never receives a cache stamp"
    );
}
