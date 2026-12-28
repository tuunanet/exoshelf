//! The durable recovery consent (exoshelf-8sfi.6.1): one pair-keyed record
//! (device-held account, signed-in account) that drives hands-off recovery.
//! It is reused for the same pair, replaced for a different one, revocable,
//! and never moves the sync decision (exoshelf-8sfi.2).

mod support;

use serde_json::json;
use support::*;

async fn consent_of(env: &Env) -> serde_json::Value {
    let status = env.call("hardcover_status", json!({})).await;
    status["recoveryConsent"].clone()
}

/// Bind 101 to this device's held work, then verify 202: the two-account
/// recovery situation.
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
async fn consent_requires_a_bound_and_a_verified_account() {
    let env = setup().await;
    let error = env
        .call_err("hardcover_set_recovery_consent", json!({}))
        .await;
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("not verified yet"),
        "unexpected error: {error}"
    );

    // A verified account without a device binding is not a pair either.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "elsewhere", "accountId": 202 }),
    )
    .await;
    let error = env
        .call_err("hardcover_set_recovery_consent", json!({}))
        .await;
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("device's Hardcover account"),
        "unexpected error: {error}"
    );
    assert_eq!(consent_of(&env).await, json!(null));
}

#[tokio::test(flavor = "multi_thread")]
async fn grant_records_the_pair_and_reuses_the_record_for_the_same_pair() {
    let env = setup().await;
    switch_to_second_account(&env).await;

    let status = env.call("hardcover_set_recovery_consent", json!({})).await;
    let record = &status["recoveryConsent"];
    assert_eq!(record["deviceAccountId"], json!(101));
    assert_eq!(record["targetAccountId"], json!(202));
    let stamped = record["consentedAt"]
        .as_str()
        .expect("consentedAt")
        .to_string();
    assert!(
        stamped.contains('T') && stamped.ends_with('Z'),
        "the consent time is an RFC 3339 timestamp: {stamped}"
    );

    // Granting again for the same pair reuses the record unchanged.
    let again = env.call("hardcover_set_recovery_consent", json!({})).await;
    assert_eq!(again["recoveryConsent"]["consentedAt"], json!(stamped));
    assert_eq!(consent_of(&env).await, again["recoveryConsent"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_different_target_account_replaces_the_record() {
    let env = setup().await;
    switch_to_second_account(&env).await;
    env.call("hardcover_set_recovery_consent", json!({})).await;

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "third", "accountId": 203 }),
    )
    .await;
    let status = env.call("hardcover_set_recovery_consent", json!({})).await;
    let record = &status["recoveryConsent"];
    assert_eq!(record["deviceAccountId"], json!(101));
    assert_eq!(record["targetAccountId"], json!(203));
    assert_eq!(status["verifiedAccountId"], json!(203));
}

#[tokio::test(flavor = "multi_thread")]
async fn revoke_clears_the_record_and_never_touches_the_sync_decision() {
    let env = setup().await;
    switch_to_second_account(&env).await;
    env.call(
        "hardcover_set_sync_choice",
        json!({ "choice": "future_only" }),
    )
    .await;
    env.call("hardcover_set_recovery_consent", json!({})).await;

    let status = env
        .call("hardcover_clear_recovery_consent", json!({}))
        .await;
    assert_eq!(status["recoveryConsent"], json!(null));
    assert_eq!(status["syncChoice"]["choice"], json!("future_only"));
    assert_eq!(status["syncChoice"]["accountId"], json!(202));
    assert_eq!(consent_of(&env).await, json!(null));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_record_survives_sign_out_and_never_moves_to_another_pair() {
    let env = setup().await;
    switch_to_second_account(&env).await;
    let granted = env.call("hardcover_set_recovery_consent", json!({})).await;

    env.call(
        "hardcover_set_session",
        json!({ "signedIn": false, "username": null, "error": null, "accountId": null }),
    )
    .await;
    assert_eq!(consent_of(&env).await, granted["recoveryConsent"]);

    // The same pair reconnects: the record still belongs to it.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "elsewhere", "accountId": 202 }),
    )
    .await;
    assert_eq!(consent_of(&env).await, granted["recoveryConsent"]);

    // A different target signs in: the record still names 202 and 101.
    env.call(
        "hardcover_set_session",
        json!({ "signedIn": true, "username": "third", "accountId": 203 }),
    )
    .await;
    let consent = consent_of(&env).await;
    assert_eq!(consent["deviceAccountId"], json!(101));
    assert_eq!(consent["targetAccountId"], json!(202));
}

#[tokio::test(flavor = "multi_thread")]
async fn dirty_reads_round_trip_per_account() {
    let env = setup().await;
    env.call(
        "hardcover_set_recovery_dirty_reads",
        json!({ "accountId": 202, "reads": { "55": [11, 12] } }),
    )
    .await;
    env.call(
        "hardcover_set_recovery_dirty_reads",
        json!({ "accountId": 203, "reads": { "77": [99] } }),
    )
    .await;

    let loaded = env
        .call(
            "hardcover_get_recovery_dirty_reads",
            json!({ "accountId": 202 }),
        )
        .await;
    assert_eq!(loaded, json!({ "55": [11, 12] }));
    let other = env
        .call(
            "hardcover_get_recovery_dirty_reads",
            json!({ "accountId": 203 }),
        )
        .await;
    assert_eq!(other, json!({ "77": [99] }));

    // Saving one account's reads never disturbs another account's debt.
    env.call(
        "hardcover_set_recovery_dirty_reads",
        json!({ "accountId": 202, "reads": {} }),
    )
    .await;
    let cleared = env
        .call(
            "hardcover_get_recovery_dirty_reads",
            json!({ "accountId": 202 }),
        )
        .await;
    assert_eq!(cleared, json!({}));
    let other = env
        .call(
            "hardcover_get_recovery_dirty_reads",
            json!({ "accountId": 203 }),
        )
        .await;
    assert_eq!(other, json!({ "77": [99] }));
}
