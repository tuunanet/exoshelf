//! The reader's explicit sync decision (exoshelf-8sfi.2): it binds to the
//! verified account, survives sign-out and a same-account reconnect, and is
//! never inherited by a different account. The hold itself does not move:
//! the sidecar keeps `different_account` while the binding is elsewhere, and
//! Electron main lifts it for post-consent turns only.

mod support;

use serde_json::json;
use support::*;

async fn choice_of(env: &Env) -> serde_json::Value {
    let status = env.call("hardcover_status", json!({})).await;
    status["syncChoice"].clone()
}

async fn hold_of(env: &Env) -> String {
    let status = env.call("hardcover_status", json!({})).await;
    status["writeHold"].as_str().expect("writeHold").to_string()
}

async fn verified_of(env: &Env) -> Option<i64> {
    let status = env.call("hardcover_status", json!({})).await;
    status["verifiedAccountId"].as_i64()
}

/// Bind 101, verify 202, then record a decision the way Settings does.
async fn switch_to_second_account(env: &Env) {
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "reader", "accountId": 101 }),
    )
    .await;
    env.call("hardcover_confirm_account", json!({})).await;
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "elsewhere", "accountId": 202 }),
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn choice_requires_a_verified_account() {
    let (env, _uid) = linked_env().await;
    let error = env
        .call_err(
            "hardcover_set_sync_choice",
            json!({ "choice": "future_only" }),
        )
        .await;
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("not verified yet"),
        "unexpected error: {error}"
    );
    assert_eq!(choice_of(&env).await, json!(null));
}

#[tokio::test(flavor = "multi_thread")]
async fn future_only_choice_binds_to_the_verified_account_and_keeps_the_hold() {
    let (env, _uid) = linked_env().await;
    switch_to_second_account(&env).await;
    assert_eq!(hold_of(&env).await, "different_account");

    let status = env
        .call(
            "hardcover_set_sync_choice",
            json!({ "choice": "future_only" }),
        )
        .await;
    assert_eq!(status["writeHold"], json!("different_account"));
    assert_eq!(status["syncChoice"]["accountId"], json!(202));
    assert_eq!(status["syncChoice"]["choice"], json!("future_only"));
    let cutoff = status["syncChoice"]["consentedAt"]
        .as_str()
        .expect("consentedAt")
        .to_string();
    assert!(
        cutoff.contains('T') && cutoff.ends_with('Z'),
        "the consent cutoff is an RFC 3339 timestamp: {cutoff}"
    );

    // Reading the status again returns the same recorded decision.
    assert_eq!(choice_of(&env).await, status["syncChoice"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn paused_choice_is_recorded_the_same_way() {
    let (env, _uid) = linked_env().await;
    switch_to_second_account(&env).await;
    let status = env
        .call("hardcover_set_sync_choice", json!({ "choice": "paused" }))
        .await;
    assert_eq!(status["syncChoice"]["choice"], json!("paused"));
    assert_eq!(status["syncChoice"]["accountId"], json!(202));
}

#[tokio::test(flavor = "multi_thread")]
async fn choice_survives_sign_out_and_same_account_reconnect() {
    let (env, _uid) = linked_env().await;
    switch_to_second_account(&env).await;
    env.call(
        "hardcover_set_sync_choice",
        json!({ "choice": "future_only" }),
    )
    .await;

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": false, "username": null, "error": null, "accountId": null }),
    )
    .await;
    assert_eq!(verified_of(&env).await, None);

    // The same account reconnects: the decision still belongs to it.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "elsewhere", "accountId": 202 }),
    )
    .await;
    let choice = choice_of(&env).await;
    assert_eq!(choice["accountId"], json!(202));
    assert_eq!(choice["choice"], json!("future_only"));
    assert_eq!(hold_of(&env).await, "different_account");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_account_never_inherits_the_previous_choice() {
    let (env, _uid) = linked_env().await;
    switch_to_second_account(&env).await;
    env.call(
        "hardcover_set_sync_choice",
        json!({ "choice": "future_only" }),
    )
    .await;

    // A third account signs in: the recorded decision stays bound to 202.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "third", "accountId": 203 }),
    )
    .await;
    let status = env.call("hardcover_status", json!({})).await;
    assert_eq!(status["verifiedAccountId"], json!(203));
    assert_eq!(status["syncChoice"]["accountId"], json!(202));
    assert_eq!(hold_of(&env).await, "different_account");
}
