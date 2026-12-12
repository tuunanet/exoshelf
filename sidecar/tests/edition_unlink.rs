//! Unlinking removes one edition relation and nothing else (ADR 0014 D9,
//! tuxbooks-qdje.3). The relation is symmetric, so either side can name the
//! pair; both books keep every kind of state the link never moved.

mod support;

use serde_json::json;

use support::edition::{find_by_path, minimal_epub, navigation_epub, setup};

#[tokio::test(flavor = "multi_thread")]
async fn unlink_removes_only_the_relation() {
    let env = setup().await;
    let source_path = env.write_book("source.epub", &minimal_epub());
    let target_path = env.write_book("target.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let source = find_by_path(&imported, &source_path);
    let target = find_by_path(&imported, &target_path);
    let source_uid = source.book_uid.clone().expect("source uid");

    env.link_provider(&source_uid, "remote-source").await;
    env.save_progress(source.id, 42.5).await;
    env.annotate(source.id, "epubcfi(/6/4!/4/2,/1:0,/1:8)")
        .await;
    env.save_progress(target.id, 90.0).await;

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;

    assert_eq!(
        env.rpc(
            "unlink_book_edition",
            json!({ "sourceBookId": target.id, "targetBookId": source.id }),
        )
        .await,
        json!(true),
        "unlink is symmetric: either side can name the pair"
    );

    for book_id in [source.id, target.id] {
        let editions = env
            .rpc("list_book_editions", json!({ "bookId": book_id }))
            .await;
        assert_eq!(
            editions.as_array().map(Vec::len),
            Some(0),
            "book {book_id} has no linked editions after unlink"
        );
    }
    assert_eq!(
        env.progress(source.id).await.expect("source progress")["progressPercent"].as_f64(),
        Some(42.5),
        "unlink keeps the source position"
    );
    assert_eq!(
        env.progress(target.id).await.expect("target progress")["progressPercent"].as_f64(),
        Some(90.0),
        "unlink keeps the target position"
    );
    assert_eq!(env.annotation_count(source.id).await, 1, "annotations stay");
    assert_eq!(
        env.provider_links(&source_uid).await.len(),
        1,
        "provider links stay"
    );

    env.rpc(
        "link_book_edition",
        json!({ "sourceBookId": source.id, "targetBookId": target.id }),
    )
    .await;
    let editions = env
        .rpc("list_book_editions", json!({ "bookId": source.id }))
        .await;
    assert_eq!(
        editions.as_array().map(Vec::len),
        Some(1),
        "the pair can be linked again"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn unlinking_an_unlinked_pair_is_rejected() {
    let env = setup().await;
    let first_path = env.write_book("first.epub", &minimal_epub());
    let second_path = env.write_book("second.epub", &navigation_epub());
    env.scan().await;
    let imported = env.books().await;
    let first = find_by_path(&imported, &first_path);
    let second = find_by_path(&imported, &second_path);

    let message = env
        .rpc_error(
            "unlink_book_edition",
            json!({ "sourceBookId": first.id, "targetBookId": second.id }),
        )
        .await;
    assert!(
        message.contains("not linked as editions"),
        "unlink of a missing relation is explicit: {message}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn unlinking_a_book_from_itself_is_rejected() {
    let env = setup().await;
    let path = env.write_book("book.epub", &minimal_epub());
    env.scan().await;
    let book = find_by_path(&env.books().await, &path);

    let message = env
        .rpc_error(
            "unlink_book_edition",
            json!({ "sourceBookId": book.id, "targetBookId": book.id }),
        )
        .await;
    assert!(message.contains("itself"), "got: {message}");
}
