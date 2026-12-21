//! Moving a provider link between linked editions is an explicit action
//! (ADR 0014 D9 amendment, exoshelf-qdje.5). The link, its cached status,
//! and its queued page-turn change owners together; reading progress and
//! annotations never move.

mod support;

use exoshelf_lib::repository::providers;
use serde_json::json;

use support::edition::{find_by_path, minimal_epub, navigation_epub, setup, PROVIDER};

#[tokio::test(flavor = "multi_thread")]
async fn moving_the_link_moves_status_and_queue_but_not_progress() {
    let env = setup().await;
    let source_path = env.write_book("original.epub", &minimal_epub());
    let target_path = env.write_book("current.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");
    let target_uid = target.book_uid.clone().expect("target uid");

    env.link_provider(&source_uid, "remote-original").await;
    env.set_provider_status(&source_uid, "reading").await;
    env.save_progress(source.id, 42.5).await;
    env.save_progress(target.id, 90.0).await;
    env.annotate(source.id, "epubcfi(/6/4!/4/2,/1:0,/1:8)")
        .await;

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    // The editions listing shows which edition holds the tether.
    let target_editions = env
        .rpc("list_book_editions", json!({ "bookId": target.id }))
        .await;
    assert_eq!(
        target_editions[0]["providers"],
        json!(["fake"]),
        "the listing reports the tether on the edition that holds it"
    );

    let outcome = env
        .rpc(
            "move_provider_links",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert_eq!(outcome["movedProviders"], json!(["fake"]));
    assert_eq!(outcome["sourceBookUid"].as_str(), Some(source_uid.as_str()));
    assert_eq!(outcome["targetBookUid"].as_str(), Some(target_uid.as_str()));

    // The tether moved exactly once, with status and queued page turn.
    assert!(
        env.provider_links(&source_uid).await.is_empty(),
        "the source must not keep a second link to the remote work"
    );
    let target_links = env.provider_links(&target_uid).await;
    assert_eq!(target_links.len(), 1, "{target_links:?}");
    assert_eq!(
        target_links[0]["remoteId"].as_str(),
        Some("remote-original")
    );
    assert_eq!(target_links[0]["status"].as_str(), Some("reading"));
    assert_eq!(
        providers::pending_progress(&env.pool, &target_uid, "fake")
            .await
            .unwrap(),
        Some(42.5),
        "the queued page turn follows the link"
    );
    assert_eq!(
        providers::pending_progress(&env.pool, &source_uid, "fake")
            .await
            .unwrap(),
        None,
        "the source keeps no queued page turn"
    );

    // Reading progress and annotations never move (ADR 0014 D9 amendment).
    let source_progress = env
        .progress(source.id)
        .await
        .expect("source progress stays");
    assert_eq!(source_progress["progressPercent"].as_f64(), Some(42.5));
    assert_eq!(
        source_progress["cfi"].as_str(),
        Some("epubcfi(/6/4!/4/2,/1:0,/1:20)")
    );
    let target_progress = env.progress(target.id).await.expect("target progress");
    assert_eq!(target_progress["progressPercent"].as_f64(), Some(90.0));
    assert_eq!(env.annotation_count(source.id).await, 1);

    // The listing tracks the tether's new owner in both directions.
    let target_editions = env
        .rpc("list_book_editions", json!({ "bookId": target.id }))
        .await;
    assert_eq!(target_editions[0]["providers"], json!([]));
    let source_editions = env
        .rpc("list_book_editions", json!({ "bookId": source.id }))
        .await;
    assert_eq!(source_editions[0]["providers"], json!(["fake"]));

    // The moved-off edition cannot be silently re-matched by auto-match.
    let miss: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_match_miss WHERE book_uid = ?1 AND provider = 'fake'",
    )
    .bind(&source_uid)
    .fetch_one(&env.pool)
    .await
    .unwrap();
    assert_eq!(miss, 1, "a move stamps a match miss for the old edition");
}

/// The tether's stored match travels with it: facts, cover reference, and the
/// reader's cached rating/status feed the receiver's Overview section.
#[tokio::test(flavor = "multi_thread")]
async fn moving_the_link_carries_the_stored_match_to_the_receiving_edition() {
    let env = setup().await;
    let source_path = env.write_book("original.epub", &minimal_epub());
    let target_path = env.write_book("current.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");
    let target_uid = target.book_uid.clone().expect("target uid");

    env.link_provider(&source_uid, "remote-original").await;
    env.set_provider_status(&source_uid, "reading").await;
    sqlx::query(
        "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts) \
         VALUES (?1, 'fake', NULL, ?2)",
    )
    .bind(&source_uid)
    .bind(r#"{"hardcoverBookId":123,"edition":{"id":11}}"#)
    .execute(&env.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) \
         VALUES (?1, 'fake', 42, ?2)",
    )
    .bind(&source_uid)
    .bind(r#"{"rating":4.5,"status":"reading"}"#)
    .execute(&env.pool)
    .await
    .unwrap();

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    env.rpc(
        "move_provider_links",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    // The tether's stored match (facts, cover reference, user book) moves too.
    let moved: Option<String> = sqlx::query_scalar(
        "SELECT facts FROM provider_match_cache \
         WHERE book_uid = ?1 AND provider = 'fake'",
    )
    .bind(&target_uid)
    .fetch_optional(&env.pool)
    .await
    .unwrap();
    assert!(
        moved.is_some(),
        "the receiver keeps the tether's stored match"
    );
    assert_eq!(
        moved.as_deref(),
        Some(r#"{"hardcoverBookId":123,"edition":{"id":11}}"#)
    );
    let moved_user_book: Option<String> = sqlx::query_scalar(
        "SELECT user_book FROM provider_user_book_cache \
         WHERE book_uid = ?1 AND provider = 'fake' AND account_id = 42",
    )
    .bind(&target_uid)
    .fetch_optional(&env.pool)
    .await
    .unwrap();
    assert_eq!(
        moved_user_book.as_deref(),
        Some(r#"{"rating":4.5,"status":"reading"}"#),
        "the cached account entry moves with the link"
    );
    let leftover: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_match_cache WHERE book_uid = ?1 AND provider = 'fake'",
    )
    .bind(&source_uid)
    .fetch_one(&env.pool)
    .await
    .unwrap();
    assert_eq!(leftover, 0, "the moved-off edition keeps no stored match");

    let target_state = env
        .rpc(
            "get_provider_match_state",
            json!({ "bookUid": target_uid, "provider": "fake" }),
        )
        .await;
    assert_eq!(
        target_state["match"]["facts"]["hardcoverBookId"],
        json!(123),
        "the receiver's match state feeds its Hardcover section"
    );
}

/// Miss rows a book currently holds, matched by (book_uid, provider).
async fn miss_count(pool: &sqlx::SqlitePool, book_uid: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM provider_match_miss WHERE book_uid = ?1")
        .bind(book_uid)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_the_link_clears_a_stale_miss_on_the_receiving_edition() {
    let env = setup().await;
    let source_path = env.write_book("original.epub", &minimal_epub());
    let target_path = env.write_book("current.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");
    let target_uid = target.book_uid.clone().expect("target uid");

    env.link_provider(&source_uid, "remote-original").await;
    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    // An earlier failed match left a miss on the edition about to receive the link.
    env.rpc(
        "record_provider_match_miss",
        json!({ "bookUid": target_uid, "provider": PROVIDER }),
    )
    .await;

    env.rpc(
        "move_provider_links",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;
    assert_eq!(
        miss_count(&env.pool, &target_uid).await,
        0,
        "the arrival clears a stored miss that contradicts the new link"
    );
    assert_eq!(
        miss_count(&env.pool, &source_uid).await,
        1,
        "the moved-off edition gains the fresh miss"
    );

    // Moving the link back keeps the same promise: the returning edition's
    // stale miss from the first move goes with the arrival.
    env.rpc(
        "move_provider_links",
        json!({ "sourceBookId": target.id, "targetBookId": source.id }),
    )
    .await;
    assert_eq!(
        miss_count(&env.pool, &source_uid).await,
        0,
        "the link's return clears the miss the first move left behind"
    );
    assert_eq!(
        miss_count(&env.pool, &target_uid).await,
        1,
        "this move's moved-off edition gains its own fresh miss"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_to_an_edition_that_tracks_the_provider_is_rejected() {
    let env = setup().await;
    let source_path = env.write_book("source.epub", &minimal_epub());
    let target_path = env.write_book("target.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");
    let target_uid = target.book_uid.clone().expect("target uid");

    env.link_provider(&source_uid, "remote-source").await;
    env.link_provider(&target_uid, "remote-target").await;
    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    let message = env
        .rpc_error(
            "move_provider_links",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert!(
        message.contains("already tracks") && message.contains("fake"),
        "a provider the target already tracks is an explicit conflict: {message}"
    );

    // The whole move is rejected: both links and the relation stand.
    assert_eq!(env.provider_links(&source_uid).await.len(), 1);
    assert_eq!(env.provider_links(&target_uid).await.len(), 1);
    assert_eq!(
        env.rpc("list_book_editions", json!({ "bookId": target.id }))
            .await
            .as_array()
            .map(Vec::len),
        Some(1),
        "the rejected move leaves the relation in place"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_without_the_edition_relation_is_rejected() {
    let env = setup().await;
    let source_path = env.write_book("source.epub", &minimal_epub());
    let target_path = env.write_book("target.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");

    env.link_provider(&source_uid, "remote-source").await;

    let message = env
        .rpc_error(
            "move_provider_links",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert!(
        message.contains("linked editions"),
        "the move is edition-scoped: {message}"
    );
    assert_eq!(
        env.provider_links(&source_uid).await.len(),
        1,
        "a rejected move leaves the link on its book"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_a_link_to_the_book_it_belongs_to_is_rejected() {
    let env = setup().await;
    let source_path = env.write_book("source.epub", &minimal_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let source_uid = source.book_uid.clone().expect("source uid");

    env.link_provider(&source_uid, "remote-source").await;

    let message = env
        .rpc_error(
            "move_provider_links",
            json!({ "sourceBookId": source.id, "targetBookId": source.id }),
        )
        .await;
    assert!(
        message.contains("cannot move a provider link to itself"),
        "a self-move is explicit: {message}"
    );
    assert_eq!(env.provider_links(&source_uid).await.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_with_no_provider_link_is_rejected() {
    let env = setup().await;
    let source_path = env.write_book("source.epub", &minimal_epub());
    let target_path = env.write_book("target.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    let message = env
        .rpc_error(
            "move_provider_links",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert!(
        message.contains("no provider link"),
        "an empty move fails loudly: {message}"
    );
}
