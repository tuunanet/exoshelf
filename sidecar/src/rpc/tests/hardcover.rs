//! Hardcover method tests: the switch and sign-in state through `dispatch`.

use super::*;

#[tokio::test(flavor = "multi_thread")]
async fn hardcover_status_answers_through_the_json_rpc_line() {
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path()).await;
    let outcome = handle_request_line(
        &state,
        &test_events(),
        r#"{"jsonrpc":"2.0","id":3,"method":"hardcover_status","params":{}}"#,
    )
    .await;
    let RequestLineOutcome::Response(line) = outcome else {
        panic!("expected a JSON-RPC response");
    };
    let response: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(response["id"], json!(3));
    assert_eq!(
        response["result"],
        json!({"enabled": false, "signedIn": false, "username": null, "error": null,
               "accountId": null, "verifiedAccountId": null, "writeHold": "unverified",
               "syncChoice": null, "recoveryConsent": null})
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn hardcover_switch_and_session_persist_in_the_local_database() {
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path()).await;
    let events = test_events();

    let initial = dispatch(&state, &events, "hardcover_status", json!({}))
        .await
        .unwrap();
    assert_eq!(
        initial,
        json!({"enabled": false, "signedIn": false, "username": null, "error": null,
               "accountId": null, "verifiedAccountId": null, "writeHold": "unverified",
               "syncChoice": null, "recoveryConsent": null}),
        "a fresh profile has Hardcover off and no sign-in"
    );

    let enabled = dispatch(
        &state,
        &events,
        "hardcover_set_enabled",
        json!({"enabled": true}),
    )
    .await
    .unwrap();
    assert_eq!(enabled["enabled"], json!(true));
    let stored: Option<String> =
        sqlx::query_scalar("SELECT value FROM sync_meta WHERE key = 'hardcover_enabled'")
            .fetch_optional(&state.db)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some("1"), "the switch persists locally");

    let signed_in = dispatch(
        &state,
        &events,
        "hardcover_set_session",
        json!({"signedIn": true, "username": "reader"}),
    )
    .await
    .unwrap();
    assert_eq!(signed_in["signedIn"], json!(true));
    assert_eq!(signed_in["username"], json!("reader"));
    assert_eq!(signed_in["error"], json!(null));

    let error = dispatch(
        &state,
        &events,
        "hardcover_set_session",
        json!({"signedIn": true, "error": "Hardcover is unreachable"}),
    )
    .await
    .unwrap();
    assert_eq!(error["signedIn"], json!(true));
    assert_eq!(error["error"], json!("Hardcover is unreachable"));

    let signed_out = dispatch(
        &state,
        &events,
        "hardcover_set_session",
        json!({"signedIn": false, "error": "The Hardcover sign-in expired"}),
    )
    .await
    .unwrap();
    assert_eq!(signed_out["signedIn"], json!(false));
    assert_eq!(signed_out["username"], json!(null));
    assert_eq!(signed_out["error"], json!("The Hardcover sign-in expired"));
    assert_eq!(
        signed_out["enabled"],
        json!(true),
        "sign-out keeps the switch"
    );

    let malformed = dispatch(
        &state,
        &events,
        "hardcover_set_enabled",
        json!({"enabled": "yes"}),
    )
    .await
    .unwrap_err();
    assert_eq!(malformed.code, -32602, "enabled must be a boolean");
}

/// A match write answers with the stored state and pushes `hardcover-changed`
/// through the dispatcher's emitter, the wiring the section refreshes on.
#[tokio::test(flavor = "multi_thread")]
async fn match_writes_emit_hardcover_changed_through_dispatch() {
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path()).await;
    let id = seed_book(&state, "Matched Book").await;
    let uid: String = sqlx::query_scalar("SELECT uid FROM book_records WHERE id = ?1")
        .bind(id)
        .fetch_one(&state.db)
        .await
        .unwrap();
    let (events, fired) = capturing_events();

    let stored = dispatch(
        &state,
        &events,
        "set_provider_match",
        json!({
            "bookUid": uid,
            "provider": "hardcover",
            "editionId": 11,
            "facts": {"hardcoverBookId": 777, "editions": []},
        }),
    )
    .await
    .unwrap();
    assert_eq!(stored["match"]["editionId"], json!(11));

    let fired = fired.lock().unwrap();
    assert!(
        fired.iter().any(|(name, payload)| *name == "hardcover-changed"
            && payload["bookUid"] == json!(uid)),
        "a hardcover-changed event carries the book uid"
    );
}
