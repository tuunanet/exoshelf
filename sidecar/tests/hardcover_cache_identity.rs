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
