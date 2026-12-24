mod support;

use exoshelf_lib::repository::books;
use serde_json::{json, Value};
use support::*;

async fn save_progress(env: &Env, book_id: i64, percent: f64) {
    env.call(
        "save_reading_progress",
        json!({
            "bookId": book_id,
            "progress": {
                "chapterHref": "chapter1.xhtml",
                "characterOffset": 120,
                "progressPercent": percent,
            },
        }),
    )
    .await;
}

async fn table_debug(env: &Env, table: &str) -> String {
    let sql = match table {
        "reading_progress" => {
            "SELECT json_group_array(json_array(book_uid, progress_percent, updated_at)) \
             FROM (SELECT * FROM reading_progress ORDER BY book_uid)"
        }
        "book_provider_links" => {
            "SELECT json_group_array(json_array(book_uid, provider, remote_id, status, updated_at)) \
             FROM (SELECT * FROM book_provider_links ORDER BY book_uid, provider)"
        }
        "book_edition_links" => {
            "SELECT json_group_array(json_array(book_uid_a, book_uid_b, linked_at)) \
             FROM (SELECT * FROM book_edition_links ORDER BY book_uid_a, book_uid_b)"
        }
        "book_provider_pending_progress" => {
            "SELECT json_group_array(json_array(book_uid, provider, progress_percent, queued_at)) \
             FROM (SELECT * FROM book_provider_pending_progress ORDER BY book_uid, provider)"
        }
        "provider_match_cache" => {
            "SELECT json_group_array(json_array(book_uid, provider, edition_id, facts, updated_at)) \
             FROM (SELECT * FROM provider_match_cache ORDER BY book_uid, provider)"
        }
        "provider_user_book_cache" => {
            "SELECT json_group_array(json_array(book_uid, provider, account_id, user_book, updated_at)) \
             FROM (SELECT * FROM provider_user_book_cache ORDER BY book_uid, provider, account_id)"
        }
        "sync_meta" => {
            "SELECT json_group_array(json_array(key, value)) \
             FROM (SELECT * FROM sync_meta ORDER BY key)"
        }
        _ => panic!("unknown table {table}"),
    };
    sqlx::query_scalar(sql).fetch_one(&env.pool).await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn hardcover_rebuild_evidence_includes_library_and_detached_books() {
    let env = setup().await;
    env.write_book("library.epub", &fixture("minimal.epub"));
    env.write_book("detached.pdf", &fixture("minimal.pdf"));
    env.scan().await;
    let imported = books::list_books(&env.pool).await.unwrap();
    let library = imported
        .iter()
        .find(|book| book.path.ends_with("library.epub"))
        .unwrap();
    let detached = imported
        .iter()
        .find(|book| book.path.ends_with("detached.pdf"))
        .unwrap();
    let library_uid = library.book_uid.clone().unwrap();
    let detached_uid = detached.book_uid.clone().unwrap();

    env.link_remote(&library_uid, "777").await;
    env.set_match(&library_uid, 11, false).await;
    save_progress(&env, library.id, 60.0).await;
    env.link_remote(&detached_uid, "778").await;
    env.call("remove_book", json!({ "bookId": detached.id }))
        .await;
    let (uid_a, uid_b) = if library_uid < detached_uid {
        (library_uid.as_str(), detached_uid.as_str())
    } else {
        (detached_uid.as_str(), library_uid.as_str())
    };
    sqlx::query("INSERT INTO book_edition_links (book_uid_a, book_uid_b) VALUES (?1, ?2)")
        .bind(uid_a)
        .bind(uid_b)
        .execute(&env.pool)
        .await
        .unwrap();

    let evidence = env.call("hardcover_rebuild_evidence", json!({})).await;
    let records = evidence.as_array().expect("evidence array");
    assert_eq!(records.len(), 2, "{evidence}");
    let library_record = records
        .iter()
        .find(|record| record["bookUid"] == json!(library_uid))
        .unwrap();
    assert_eq!(library_record["bookId"], json!(library.id));
    assert_eq!(library_record["title"], json!(library.title));
    assert_eq!(library_record["progressPercent"], json!(60.0));
    assert!(library_record["progressUpdatedAt"].is_string());
    assert_eq!(library_record["link"]["remoteId"], json!("777"));
    assert_eq!(library_record["match"]["editionId"], json!(11));
    assert!(library_record["match"]["facts"]
        .as_str()
        .unwrap()
        .contains("\"hardcoverBookId\":777"));
    assert!(library_record["match"]["updatedAt"].is_string());
    assert_eq!(
        library_record["editionLinkBookUids"],
        json!([detached_uid.as_str()])
    );

    let detached_record = records
        .iter()
        .find(|record| record["bookUid"] == json!(detached_uid))
        .unwrap();
    assert_eq!(detached_record["bookId"], json!(detached.id));
    assert_eq!(detached_record["progressPercent"], Value::Null);
    assert_eq!(detached_record["progressUpdatedAt"], Value::Null);
    assert_eq!(detached_record["link"]["remoteId"], json!("778"));
    assert_eq!(
        detached_record["editionLinkBookUids"],
        json!([library_uid.as_str()])
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn hardcover_rebuild_evidence_preserves_account_provenance_without_writes() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    let book_id = books::list_books(&env.pool)
        .await
        .unwrap()
        .pop()
        .unwrap()
        .id;
    save_progress(&env, book_id, 0.0).await;

    env.set_verified_account(Some(101)).await;
    env.call(
        "set_provider_match_user_book",
        json!({
            "bookUid": uid,
            "provider": PROVIDER,
            "status": "Did Not Finish",
            "userBookId": 9001,
            "progressPages": 0,
            "removedOnSite": true,
        }),
    )
    .await;
    env.set_verified_account(Some(202)).await;
    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER, "status": "reading" }),
    )
    .await;
    sqlx::query(
        "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) \
         VALUES (?1, ?2, 0, ?3)",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .bind(r#"{"status":"paused"}"#)
    .execute(&env.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_provider_pending_progress \
         (book_uid, provider, progress_percent, queued_at) \
         VALUES (?1, ?2, 42.0, '2026-01-01T00:00:00.000Z') \
         ON CONFLICT(book_uid, provider) DO UPDATE SET \
         progress_percent = excluded.progress_percent, queued_at = excluded.queued_at",
    )
    .bind(&uid)
    .bind(PROVIDER)
    .execute(&env.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO book_provider_links \
         (book_uid, provider, remote_id) VALUES (?1, 'other', '999')",
    )
    .bind(&uid)
    .execute(&env.pool)
    .await
    .unwrap();

    let tables = [
        "reading_progress",
        "book_provider_links",
        "book_edition_links",
        "book_provider_pending_progress",
        "provider_match_cache",
        "provider_user_book_cache",
        "sync_meta",
    ];
    let mut before = Vec::new();
    for table in tables {
        before.push(table_debug(&env, table).await);
    }
    let events_before = env.fired.lock().unwrap().clone();

    let evidence = env.call("hardcover_rebuild_evidence", json!({})).await;
    assert_eq!(evidence.as_array().unwrap().len(), 1);
    let record = &evidence[0];
    assert_eq!(record["progressPercent"], json!(0.0));
    assert_eq!(record["link"]["remoteId"], json!("777"));
    assert_eq!(record["pendingProgress"]["progressPercent"], json!(42.0));
    assert_eq!(
        record["pendingProgress"]["queuedAt"],
        json!("2026-01-01T00:00:00.000Z")
    );
    let cached = record["cachedEntries"].as_array().unwrap();
    assert_eq!(cached.len(), 3, "{cached:?}");
    for account_id in [0, 101, 202] {
        let entry = cached
            .iter()
            .find(|entry| entry["accountId"] == json!(account_id))
            .unwrap();
        assert!(entry["userBook"].is_string());
        assert!(entry["updatedAt"].is_string());
        let payload = entry["userBook"].as_str().unwrap();
        if account_id == 0 {
            assert!(
                !payload.contains("hardcoverBookId"),
                "legacy row stays unbound"
            );
        } else {
            assert!(payload.contains("\"hardcoverBookId\":777"), "{payload}");
        }
    }
    assert!(cached
        .iter()
        .find(|entry| entry["accountId"] == json!(101))
        .unwrap()["userBook"]
        .as_str()
        .unwrap()
        .contains("Did Not Finish"));

    for (index, table) in tables.into_iter().enumerate() {
        assert_eq!(table_debug(&env, table).await, before[index], "{table}");
    }
    assert_eq!(*env.fired.lock().unwrap(), events_before);
}

#[tokio::test(flavor = "multi_thread")]
async fn hardcover_settings_changes_return_current_account_state() {
    let env = setup().await;

    let enabled = env
        .call("hardcover_set_enabled", json!({ "enabled": true }))
        .await;
    assert_eq!(enabled["enabled"], json!(true));
    let session = env
        .call(
            "hardcover_set_session",
            json!({
                "signedIn": true,
                "username": "reader",
                "error": null,
                "accountId": 101,
            }),
        )
        .await;
    assert_eq!(session["signedIn"], json!(true));
    assert_eq!(session["verifiedAccountId"], json!(101));

    let status = env.call("hardcover_status", json!({})).await;
    assert_eq!(status["enabled"], json!(true));
    assert_eq!(status["signedIn"], json!(true));
    assert_eq!(status["verifiedAccountId"], json!(101));
}
