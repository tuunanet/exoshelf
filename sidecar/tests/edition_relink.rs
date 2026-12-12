mod support;

use exoshelf_lib::repository::providers;
use serde_json::json;

use support::edition::{find_by_path, minimal_epub, navigation_epub, setup, PROVIDER};

#[tokio::test(flavor = "multi_thread")]
async fn confirmed_link_records_a_pure_relation() {
    let env = setup().await;
    let source_path = env.write_book("original.epub", &minimal_epub());
    let target_path = env.write_book("current.epub", &navigation_epub());
    env.scan().await;

    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source durable uid");
    let target_uid = target.book_uid.clone().expect("target durable uid");

    env.link_provider(&source_uid, "remote-original").await;
    env.set_provider_status(&source_uid, "reading").await;
    env.save_progress(source.id, 42.5).await;
    env.save_progress(target.id, 90.0).await;
    env.annotate(source.id, "epubcfi(/6/4!/4/2,/1:0,/1:8)")
        .await;

    assert_eq!(
        env.rpc("remove_book", json!({ "bookId": source.id })).await,
        json!(true)
    );
    let history = env.history().await;
    assert_eq!(history.len(), 1, "the original is in Reading history");
    assert_eq!(history[0]["id"].as_i64(), Some(source.id));
    assert_eq!(history[0]["annotationCount"].as_i64(), Some(1));
    assert_eq!(history[0]["progressPercent"].as_f64(), Some(42.5));
    assert_eq!(
        history[0]["providerLinks"].as_array().map(Vec::len),
        Some(1)
    );
    assert_eq!(
        env.progress(target.id).await.expect("target was opened")["progressPercent"].as_f64(),
        Some(90.0)
    );

    let outcome = env
        .rpc(
            "link_book_edition",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert_eq!(outcome["sourceBookId"].as_i64(), Some(source.id));
    assert_eq!(outcome["targetBookId"].as_i64(), Some(target.id));
    assert_eq!(outcome["sourceBookUid"].as_str(), Some(source_uid.as_str()));
    assert_eq!(outcome["targetBookUid"].as_str(), Some(target_uid.as_str()));
    assert!(
        outcome.get("copiedProgressPercent").is_none(),
        "the link copies no percentage: {outcome}"
    );
    assert!(
        outcome.get("movedProviders").is_none(),
        "the link moves no provider: {outcome}"
    );

    let durable_books: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_records")
        .fetch_one(&env.pool)
        .await
        .unwrap();
    assert_eq!(durable_books, 2);
    let library = env.books().await;
    assert_eq!(library.len(), 1, "only the current edition is a membership");
    assert_eq!(library[0].id, target.id);
    assert_eq!(
        find_by_path(&library, &target_path).book_uid.as_deref(),
        Some(target_uid.as_str())
    );

    let target_progress = env.progress(target.id).await.expect("target progress");
    assert_eq!(target_progress["bookId"].as_i64(), Some(target.id));
    assert_eq!(target_progress["progressPercent"].as_f64(), Some(90.0));
    assert_eq!(
        target_progress["cfi"].as_str(),
        Some("epubcfi(/6/4!/4/2,/1:0,/1:20)")
    );

    let source_progress = env
        .progress(source.id)
        .await
        .expect("source progress stays");
    assert_eq!(source_progress["progressPercent"].as_f64(), Some(42.5));
    assert_eq!(
        source_progress["cfi"].as_str(),
        Some("epubcfi(/6/4!/4/2,/1:0,/1:20)")
    );
    assert_eq!(source_progress["engine"].as_str(), Some("readium"));
    assert_eq!(env.annotation_count(source.id).await, 1);
    assert_eq!(env.annotation_count(target.id).await, 0);

    let source_links = env.provider_links(&source_uid).await;
    assert_eq!(source_links.len(), 1, "{source_links:?}");
    assert_eq!(
        source_links[0]["remoteId"].as_str(),
        Some("remote-original")
    );
    assert_eq!(source_links[0]["status"].as_str(), Some("reading"));
    assert!(
        env.provider_links(&target_uid).await.is_empty(),
        "the target gains no provider link"
    );
    assert_eq!(
        providers::pending_progress(&env.pool, &source_uid, PROVIDER)
            .await
            .unwrap(),
        Some(42.5)
    );
    assert_eq!(
        providers::pending_progress(&env.pool, &target_uid, PROVIDER)
            .await
            .unwrap(),
        None
    );

    let history = env.history().await;
    assert_eq!(history.len(), 1);
    assert_eq!(history[0]["id"].as_i64(), Some(source.id));
    assert_eq!(history[0]["annotationCount"].as_i64(), Some(1));
    assert_eq!(history[0]["progressPercent"].as_f64(), Some(42.5));
    assert_eq!(
        history[0]["providerLinks"].as_array().map(Vec::len),
        Some(1)
    );

    let target_editions = env
        .rpc("list_book_editions", json!({ "bookId": target.id }))
        .await;
    assert_eq!(target_editions.as_array().map(Vec::len), Some(1));
    assert_eq!(target_editions[0]["id"].as_i64(), Some(source.id));
    assert_eq!(
        target_editions[0]["bookUid"].as_str(),
        Some(source_uid.as_str())
    );
    assert_eq!(target_editions[0]["inLibrary"].as_bool(), Some(false));
    assert_eq!(target_editions[0]["progressPercent"].as_f64(), Some(42.5));
    let source_editions = env
        .rpc("list_book_editions", json!({ "bookId": source.id }))
        .await;
    assert_eq!(source_editions.as_array().map(Vec::len), Some(1));
    assert_eq!(source_editions[0]["id"].as_i64(), Some(target.id));
    assert_eq!(source_editions[0]["inLibrary"].as_bool(), Some(true));
    assert_eq!(source_editions[0]["progressPercent"].as_f64(), Some(90.0));
}

#[tokio::test(flavor = "multi_thread")]
async fn duplicate_edition_link_is_rejected() {
    let env = setup().await;
    let first_path = env.write_book("first.epub", &minimal_epub());
    let second_path = env.write_book("second.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let first = find_by_path(&imported, &first_path);
    let second = find_by_path(&imported, &second_path);

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": first.id, "targetBookId": second.id }),
    )
    .await;

    let library = env.books().await;
    assert_eq!(
        library.len(),
        2,
        "both editions keep their library membership"
    );
    assert!(library.iter().any(|book| book.id == first.id));
    assert!(library.iter().any(|book| book.id == second.id));
    assert_ne!(
        first.book_uid, second.book_uid,
        "linking never merges durable identities"
    );

    let message = env
        .rpc_error(
            "link_book_edition",
            json!({ "sourceBookId": second.id, "targetBookId": first.id }),
        )
        .await;
    assert!(
        message.contains("already linked as editions"),
        "duplicate link is explicit: {message}"
    );

    let editions = env
        .rpc("list_book_editions", json!({ "bookId": first.id }))
        .await;
    assert_eq!(
        editions.as_array().map(Vec::len),
        Some(1),
        "one relation per pair"
    );
    assert!(editions[0]["progressPercent"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_links_stay_with_their_books() {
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

    let outcome = env
        .rpc(
            "link_book_edition",
            json!({ "sourceBookId": source.id, "targetBookId": target.id }),
        )
        .await;
    assert_eq!(outcome["targetBookId"].as_i64(), Some(target.id));

    assert_eq!(
        env.rpc("list_book_editions", json!({ "bookId": target.id }))
            .await
            .as_array()
            .map(Vec::len),
        Some(1),
        "the relation is recorded"
    );
    let source_links = env.provider_links(&source_uid).await;
    let target_links = env.provider_links(&target_uid).await;
    assert_eq!(source_links.len(), 1);
    assert_eq!(source_links[0]["remoteId"].as_str(), Some("remote-source"));
    assert_eq!(target_links.len(), 1);
    assert_eq!(target_links[0]["remoteId"].as_str(), Some("remote-target"));
}

#[tokio::test(flavor = "multi_thread")]
async fn linking_a_book_to_itself_is_rejected() {
    let env = setup().await;
    let path = env.write_book("book.epub", &minimal_epub());
    env.scan().await;
    let book = find_by_path(&env.books().await, &path);

    let message = env
        .rpc_error(
            "link_book_edition",
            json!({ "sourceBookId": book.id, "targetBookId": book.id }),
        )
        .await;
    assert!(message.contains("itself"), "got: {message}");
}
