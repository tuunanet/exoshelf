//! Provider match cache, miss cache, and cover/page-count commands
//! (exoshelf-qcax.3): the JSON-RPC methods the Hardcover adapter and the
//! renderer drive. No network call anywhere.

mod support;

use std::collections::BTreeSet;
use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::json;
use support::*;

/// A match is stored beside its link, read back as the exact state the
/// section renders, and both writes notify the renderer.
#[tokio::test(flavor = "multi_thread")]
async fn matched_edition_round_trips_through_the_json_rpc_line() {
    let (env, uid) = linked_env().await;
    let stored = env.set_match(&uid, 11, true).await;
    assert_eq!(stored["match"]["editionId"], json!(11));
    assert_eq!(stored["match"]["facts"], facts());
    assert_eq!(stored["missCheckedAt"], json!(null));
    assert_eq!(stored["userBook"], json!(null));
    let cover_path = stored["match"]["coverPath"].as_str().expect("cover path");
    assert!(
        Path::new(cover_path).is_file(),
        "the downloaded cover lands in the artwork cache"
    );

    let read_back = env.state_of(&uid).await;
    assert_eq!(read_back, stored, "get returns what set stored");

    assert_eq!(
        env.changed_uid_set(),
        BTreeSet::from([uid.clone()]),
        "link and match both notify the section about this book"
    );
}

/// Switching editions moves `editionId` only; an id outside the cached
/// switch list is rejected without changing anything.
#[tokio::test(flavor = "multi_thread")]
async fn switching_the_edition_keeps_the_remote_book_and_rejects_unknown_editions() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    let switched = env
        .call(
            "set_provider_match_edition",
            json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 22 }),
        )
        .await;
    assert_eq!(switched["match"]["editionId"], json!(22));
    assert_eq!(
        switched["match"]["facts"]["edition"],
        json!({ "id": 22, "format": "hardcover", "pages": 344,
                "publisher": "Pub", "isbn13": "9780000000028",
                "isbn10": null, "releaseYear": 1999 }),
        "the shown edition facts follow the switch, not just the id"
    );
    assert_eq!(
        env.state_of(&uid).await["match"]["facts"]["edition"],
        switched["match"]["facts"]["edition"],
        "the switched edition is what every later read returns"
    );
    assert_eq!(
        switched["match"]["facts"]["hardcoverBookId"],
        json!(777),
        "the remote book id never changes with the edition"
    );

    let err = env
        .call_err(
            "set_provider_match_edition",
            json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 999 }),
        )
        .await;
    assert_eq!(err["code"], json!(-32000));
    let after = env.state_of(&uid).await;
    assert_eq!(
        after["match"]["editionId"],
        json!(22),
        "a rejected switch leaves the stored match alone"
    );
}

/// A "nothing found" answer is stamped with the sidecar clock, an accepted
/// match clears it, and unlinking drops the match and records a fresh miss.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_found_is_recorded_cleared_and_refreshed_by_unlink() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    env.call(
        "record_provider_match_miss",
        json!({ "bookUid": uid, "provider": PROVIDER }),
    )
    .await;
    let missed = env.state_of(&uid).await;
    let checked_at = missed["missCheckedAt"].as_str().expect("miss timestamp");
    assert!(
        checked_at.ends_with('Z') && checked_at.contains('T'),
        "RFC3339 sidecar clock: {checked_at}"
    );
    assert!(
        missed["match"].is_object(),
        "recording a miss does not touch the stored match"
    );

    env.set_match(&uid, 11, false).await;
    let cleared = env.state_of(&uid).await;
    assert_eq!(
        cleared["missCheckedAt"],
        json!(null),
        "an accepted match clears the miss"
    );

    let removed = env
        .call(
            "unlink_provider_book",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    assert_eq!(removed, json!(true));
    let after_unlink = env.state_of(&uid).await;
    assert_eq!(after_unlink["match"], json!(null));
    let refreshed = after_unlink["missCheckedAt"]
        .as_str()
        .expect("miss timestamp");
    assert!(
        refreshed >= checked_at,
        "unlink records a miss so auto-match stays quiet"
    );
    assert_eq!(
        env.changed_uid_set(),
        BTreeSet::from([uid.clone()]),
        "link, set, miss, set, and unlink each notify the section about this book"
    );
}

/// Reset deletes the provider link and the matched state together: the
/// section must not resurrect an old match, and auto-match can run again.
#[tokio::test(flavor = "multi_thread")]
async fn reset_clears_the_match_and_the_miss_together() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.call(
        "record_provider_match_miss",
        json!({ "bookUid": uid, "provider": PROVIDER }),
    )
    .await;
    let book_id: i64 = sqlx::query_scalar("SELECT id FROM book_records WHERE uid = ?1")
        .bind(&uid)
        .fetch_one(&env.pool)
        .await
        .unwrap();

    env.call("reset_book_reading_data", json!({ "bookId": book_id }))
        .await;

    let after = env.state_of(&uid).await;
    assert_eq!(after["match"], json!(null), "the match goes with the link");
    assert_eq!(
        after["missCheckedAt"],
        json!(null),
        "the miss goes too, so auto-match may run again"
    );
    assert_eq!(after["userBook"], json!(null));

    env.call(
        "record_provider_match_miss",
        json!({ "bookUid": uid, "provider": PROVIDER }),
    )
    .await;
    assert!(
        env.state_of(&uid).await["missCheckedAt"].is_string(),
        "a fresh miss can be recorded after reset"
    );
}

/// The reader's remote rating and status merge: an omitted field keeps its
/// value, an explicit null clears it.
#[tokio::test(flavor = "multi_thread")]
async fn user_book_rating_and_status_merge_into_the_match_state() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.set_verified_account(Some(101)).await;

    let first = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "rating": 4.5, "status": "reading" }),
        )
        .await;
    assert_eq!(first["userBook"]["rating"], json!(4.5));
    assert_eq!(first["userBook"]["status"], json!("reading"));
    assert!(
        first["userBook"]["progressPages"].is_null(),
        "a rating-only write leaves the cached position untouched"
    );

    let cleared = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "rating": null }),
        )
        .await;
    assert_eq!(
        cleared["userBook"]["rating"],
        json!(null),
        "an explicit null clears the rating"
    );
    assert_eq!(
        cleared["userBook"]["status"],
        json!("reading"),
        "the status is kept"
    );

    let moved = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "status": "finished" }),
        )
        .await;
    assert_eq!(moved["userBook"]["rating"], json!(null));
    assert_eq!(moved["userBook"]["status"], json!("finished"));

    let positioned = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "userBookId": 9,
                    "progress": 0.5, "progressPages": 42, "editionId": 11 }),
        )
        .await;
    assert_eq!(positioned["userBook"]["userBookId"], json!(9));
    assert_eq!(positioned["userBook"]["progress"], json!(0.5));
    assert_eq!(positioned["userBook"]["progressPages"], json!(42));
    assert_eq!(positioned["userBook"]["editionId"], json!(11));
    assert_eq!(
        positioned["userBook"]["status"],
        json!("finished"),
        "a position write leaves the cached status alone"
    );
    assert_eq!(
        env.changed_uid_set(),
        BTreeSet::from([uid.clone()]),
        "link, match, and each write notify the section about this book"
    );
}

/// The site-side removal marker is part of the cached user book, can be set
/// and cleared, and a re-match clears it.
#[tokio::test(flavor = "multi_thread")]
async fn removal_marker_round_trips_and_clears_on_rematch() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;
    env.set_verified_account(Some(101)).await;

    let marked = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "status": "reading", "userBookId": 9, "removedOnSite": true }),
        )
        .await;
    assert_eq!(marked["userBook"]["removedOnSite"], json!(true));
    assert_eq!(marked["userBook"]["userBookId"], json!(9));

    let kept = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "status": null, "userBookId": null, "removedOnSite": true }),
        )
        .await;
    assert_eq!(kept["userBook"]["removedOnSite"], json!(true));
    assert_eq!(kept["userBook"]["userBookId"], json!(null));
    assert_eq!(kept["userBook"]["status"], json!(null));

    let cleared = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "status": "paused", "removedOnSite": false }),
        )
        .await;
    assert_eq!(cleared["userBook"]["removedOnSite"], json!(false));
    assert_eq!(cleared["userBook"]["status"], json!("paused"));

    env.call(
        "set_provider_match_user_book",
        json!({ "bookUid": uid, "provider": PROVIDER, "removedOnSite": true }),
    )
    .await;
    env.set_match(&uid, 22, false).await;
    assert_eq!(
        env.state_of(&uid).await["userBook"]["removedOnSite"],
        json!(false),
        "re-matching the book clears the removal marker"
    );
}

/// Sign-out forgets the account-specific cache: every cached user book goes,
/// while matches and links stay.
#[tokio::test(flavor = "multi_thread")]
async fn clearing_the_account_cache_keeps_matches_and_links() {
    let env = setup().await;
    env.write_book("book.epub", &fixture("minimal.epub"));
    env.write_book("book.pdf", &fixture("minimal.pdf"));
    env.scan().await;
    let epub = env.uid(".epub").await;
    let pdf = env.uid(".pdf").await;
    env.set_verified_account(Some(101)).await;
    for (uid, remote_id) in [(&epub, "777"), (&pdf, "778")] {
        env.link_remote(uid, remote_id).await;
        let mut matched_facts = facts();
        matched_facts["hardcoverBookId"] = json!(remote_id.parse::<i64>().unwrap());
        env.call(
            "set_provider_match",
            json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 11,
                    "facts": matched_facts }),
        )
        .await;
        env.call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "rating": 4.5, "status": "reading" }),
        )
        .await;
    }

    env.call(
        "clear_provider_match_account_cache",
        json!({ "provider": PROVIDER }),
    )
    .await;

    for uid in [&epub, &pdf] {
        let state = env.state_of(uid).await;
        assert_eq!(state["userBook"], json!(null), "the account cache is gone");
        assert!(
            state["match"].is_object(),
            "the catalog facts stay for the section"
        );
        let links = env
            .call("list_provider_links", json!({ "bookUid": uid }))
            .await;
        assert_eq!(
            links.as_array().map(Vec::len),
            Some(1),
            "sign-out keeps the provider link"
        );
    }
    let leftover: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM provider_user_book_cache WHERE provider = ?1")
            .bind(PROVIDER)
            .fetch_one(&env.pool)
            .await
            .unwrap();
    assert_eq!(leftover, 0, "every account's cached entries go");
}

/// The startup sweep removes an orphan cover beside a stored match cover and
/// keeps the referenced one.
#[tokio::test(flavor = "multi_thread")]
async fn a_stored_match_cover_survives_the_startup_sweep() {
    let (env, uid) = linked_env().await;
    let stored = env.set_match(&uid, 11, true).await;
    let cover = stored["match"]["coverPath"]
        .as_str()
        .expect("cover path")
        .to_string();

    let orphan = env.covers.join("orphan.png");
    std::fs::write(&orphan, b"unreferenced").unwrap();

    let removed =
        exoshelf_lib::services::artwork_cache::sweep_unreferenced_covers(&env.pool, &env.covers)
            .await
            .unwrap();

    assert_eq!(removed, 1, "only the orphan goes");
    assert!(Path::new(&cover).is_file(), "the match cover survives");
    assert!(!orphan.exists());
    assert_eq!(env.state_of(&uid).await["match"]["coverPath"], json!(cover));
}

/// A candidate cover has no database reference, so the sweep removes it.
#[tokio::test(flavor = "multi_thread")]
async fn cache_provider_cover_writes_an_unreferenced_transient_file() {
    let env = setup().await;

    let result = env
        .call(
            "cache_provider_cover",
            json!({ "bytes": BASE64.encode(b"candidate-cover"), "mediaType": "image/jpeg" }),
        )
        .await;
    let path = result["path"].as_str().expect("stored path").to_string();
    assert!(Path::new(&path).is_file());

    let removed =
        exoshelf_lib::services::artwork_cache::sweep_unreferenced_covers(&env.pool, &env.covers)
            .await
            .unwrap();
    assert_eq!(removed, 1, "no row references a candidate cover");
    assert!(!Path::new(&path).exists());
}

/// The bounded count for a PDF; null for an EPUB, an unknown book, and a
/// file the parser rejects.
#[tokio::test(flavor = "multi_thread")]
async fn count_book_pages_counts_a_pdf_and_stays_null_elsewhere() {
    let env = setup().await;
    env.write_book("book.epub", &fixture("minimal.epub"));
    env.write_book("book.pdf", &fixture("minimal.pdf"));
    env.scan().await;

    let pdf_uid = env.uid("book.pdf").await;
    let counted = env
        .call("count_book_pages", json!({ "bookUid": pdf_uid }))
        .await;
    assert_eq!(
        counted,
        json!({ "pageCount": 3 }),
        "minimal.pdf has three pages (pdfinfo)"
    );

    let epub_uid = env.uid(".epub").await;
    assert_eq!(
        env.call("count_book_pages", json!({ "bookUid": epub_uid }))
            .await,
        json!(null),
        "an EPUB has no page count"
    );

    let missing = env
        .call(
            "count_book_pages",
            json!({ "bookUid": "00000000000000000000000000000000" }),
        )
        .await;
    assert_eq!(missing, json!(null), "an unknown book counts nothing");

    // Overwrite the file with bytes the parser rejects: failure is null,
    // never an error.
    std::fs::write(env.library.join("book.pdf"), b"definitely not a pdf").unwrap();
    assert_eq!(
        env.call("count_book_pages", json!({ "bookUid": pdf_uid }))
            .await,
        json!(null),
        "a file the parser rejects counts nothing"
    );
}
