//! "Update from Hardcover" metadata surface (tuxbooks-qcax.5): the
//! adapter-internal overrides-only apply and cover-from-bytes commands at the
//! JSON-RPC line boundary. Nothing here touches the network.

mod support;

use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use exoshelf_lib::repository::books;
use serde_json::{json, Value};
use support::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nhardcover-cover-bytes";

async fn imported_env() -> (Env, i64, std::path::PathBuf) {
    let env = setup().await;
    let path = env.write_book("book.epub", &fixture("minimal.epub"));
    env.scan().await;
    let mut rows = books::list_books(&env.pool).await.unwrap();
    assert_eq!(rows.len(), 1, "the fixture imported as one book");
    (env, rows.remove(0).id, path)
}

fn form(source: &Value) -> Value {
    json!({
        "title": "A Curated Title",
        "subtitle": "A Curated Subtitle",
        "publisher": source["publisher"],
        "language": source["language"],
        "isbn": source["isbn"],
        "description": "A curated description.",
        "publicationDate": "2024-01-02",
        "series": "The Curated Series",
        "seriesIndex": 2.0,
        "authors": ["Ada Lovelace", "Grace Hopper"],
        "subjects": ["Fiction", "Computing"],
    })
}

fn changed_names(env: &Env) -> Vec<&'static str> {
    env.fired
        .lock()
        .unwrap()
        .iter()
        .map(|(name, _)| *name)
        .collect()
}

/// Applying the comparison's picks writes overrides and changes the effective
/// view, while the source file keeps the exact bytes and mtime it had before.
#[tokio::test(flavor = "multi_thread")]
async fn applying_overrides_changes_values_and_flags_but_not_the_file() {
    let (env, book_id, path) = imported_env().await;
    let before = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    let source = before["source"].clone();
    assert_eq!(source["title"], json!("A Minimal Book"));
    assert_eq!(source["authors"], json!(["Ada Lovelace"]));

    let bytes_before = std::fs::read(&path).unwrap();
    let mtime_before = std::fs::metadata(&path).unwrap().modified().unwrap();

    let applied = env
        .call(
            "apply_book_metadata",
            json!({ "bookId": book_id, "form": form(&source) }),
        )
        .await;

    assert_eq!(applied["effective"]["title"], json!("A Curated Title"));
    assert_eq!(
        applied["effective"]["subtitle"],
        json!("A Curated Subtitle")
    );
    assert_eq!(
        applied["effective"]["description"],
        json!("A curated description.")
    );
    assert_eq!(applied["effective"]["publicationDate"], json!("2024-01-02"));
    assert_eq!(applied["effective"]["series"], json!("The Curated Series"));
    assert_eq!(applied["effective"]["seriesIndex"], json!(2.0));
    assert_eq!(
        applied["effective"]["authors"],
        json!(["Ada Lovelace", "Grace Hopper"])
    );
    assert_eq!(
        applied["effective"]["subjects"],
        json!(["Computing", "Fiction"]),
        "subjects read back in name order, as the library always stores them"
    );
    assert_eq!(
        applied["effective"]["publisher"], source["publisher"],
        "values that already match the source stay inherited"
    );
    assert_eq!(
        applied["overridden"]["publisher"],
        json!(false),
        "an unchanged value is not an override"
    );

    assert_eq!(applied["overridden"]["title"], json!(true));
    assert_eq!(applied["overridden"]["subtitle"], json!(true));
    assert_eq!(applied["overridden"]["description"], json!(true));
    assert_eq!(applied["overridden"]["publicationDate"], json!(true));
    assert_eq!(applied["overridden"]["series"], json!(true));
    assert_eq!(applied["overridden"]["authors"], json!(true));
    assert_eq!(applied["overridden"]["subjects"], json!(true));
    assert_eq!(applied["overridden"]["cover"], json!(false));
    assert_eq!(applied["source"]["title"], source["title"]);

    assert_eq!(std::fs::read(&path).unwrap(), bytes_before);
    assert_eq!(
        std::fs::metadata(&path).unwrap().modified().unwrap(),
        mtime_before,
        "the overrides path never rewrites the book file"
    );
    assert!(
        changed_names(&env).contains(&"library-changed"),
        "applying notifies the library"
    );
}

/// Reset drops every override and the source-file values come back, including
/// the lists and the extracted cover.
#[tokio::test(flavor = "multi_thread")]
async fn reset_restores_the_source_after_an_apply() {
    let (env, book_id, _path) = imported_env().await;
    let before = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    env.call(
        "apply_book_metadata",
        json!({ "bookId": book_id, "form": form(&before["source"]) }),
    )
    .await;

    let reset = env
        .call("reset_book_metadata", json!({ "bookId": book_id }))
        .await;
    assert_eq!(reset["effective"]["title"], json!("A Minimal Book"));
    assert_eq!(reset["effective"]["authors"], json!(["Ada Lovelace"]));
    assert_eq!(reset["overridden"]["title"], json!(false));
    assert_eq!(reset["overridden"]["authors"], json!(false));
    assert_eq!(reset["overridden"]["subjects"], json!(false));
    assert_eq!(reset["overridden"]["series"], json!(false));
}

/// An empty title and an unknown book are both rejected without writing.
#[tokio::test(flavor = "multi_thread")]
async fn empty_title_and_unknown_book_are_rejected() {
    let (env, book_id, _path) = imported_env().await;
    let before = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    let mut blank = form(&before["source"]);
    blank["title"] = json!("   ");

    let err = env
        .call_err(
            "apply_book_metadata",
            json!({ "bookId": book_id, "form": blank }),
        )
        .await;
    assert!(
        err["message"]
            .as_str()
            .unwrap()
            .contains("title must not be empty"),
        "got: {err}"
    );

    let unknown = env
        .call_err(
            "apply_book_metadata",
            json!({ "bookId": 999_999, "form": form(&before["source"]) }),
        )
        .await;
    assert_eq!(unknown["message"], json!("not found"));

    let unchanged = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    assert_eq!(unchanged["overridden"]["title"], json!(false));
}

/// Cover bytes are sniffed, written into the artwork cache, and stored as the
/// cover override while every other override survives.
#[tokio::test(flavor = "multi_thread")]
async fn cover_bytes_write_a_cached_file_and_preserve_other_overrides() {
    let (env, book_id, _path) = imported_env().await;
    let before = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    let source_cover = before["sourceCoverPath"].clone();
    env.call(
        "apply_book_metadata",
        json!({ "bookId": book_id, "form": form(&before["source"]) }),
    )
    .await;

    let book = env
        .call(
            "set_book_cover_bytes",
            json!({ "bookId": book_id, "bytes": BASE64.encode(PNG) }),
        )
        .await;
    let cover_path = book["coverPath"].as_str().expect("cover path");
    assert!(Path::new(cover_path).is_file());
    assert_eq!(std::fs::read(cover_path).unwrap(), PNG);

    let view = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    assert_eq!(view["coverPath"], json!(cover_path));
    assert_ne!(view["coverPath"], source_cover);
    assert_eq!(view["overridden"]["cover"], json!(true));
    assert_eq!(view["overridden"]["title"], json!(true));
    assert_eq!(view["effective"]["title"], json!("A Curated Title"));
    assert!(changed_names(&env).contains(&"library-changed"));
}

/// Non-image bytes and invalid base64 are rejected and leave the cover alone.
#[tokio::test(flavor = "multi_thread")]
async fn cover_bytes_reject_non_images_and_bad_base64() {
    let (env, book_id, _path) = imported_env().await;

    let err = env
        .call_err(
            "set_book_cover_bytes",
            json!({ "bookId": book_id, "bytes": BASE64.encode(b"plain text") }),
        )
        .await;
    assert!(
        err["message"]
            .as_str()
            .unwrap()
            .contains("not a PNG, JPEG, GIF, or WebP"),
        "got: {err}"
    );

    let err = env
        .call_err(
            "set_book_cover_bytes",
            json!({ "bookId": book_id, "bytes": "!!!!" }),
        )
        .await;
    assert!(
        err["message"].as_str().unwrap().contains("not base64"),
        "got: {err}"
    );

    let view = env
        .call("get_book_metadata", json!({ "bookId": book_id }))
        .await;
    assert_eq!(view["overridden"]["cover"], json!(false));
}
