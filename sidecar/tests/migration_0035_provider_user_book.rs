//! Migration 0035: the cached user book moves into its own account-scoped
//! table (`provider_user_book_cache`, exoshelf-8sfi.1). Rows an earlier
//! release wrote without an account arrive as unowned (account 0): they stay
//! held and invisible until the reader confirms the owner.

use std::path::Path;

use exoshelf_lib::db::connection::init_pool_recovering;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

/// A copy of the migration set up to and including `max_version`, so a test
/// can create the schema an earlier release shipped.
async fn migrator_through(dir: &Path, max_version: u64) -> sqlx::migrate::Migrator {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let target = dir.join(format!("migrations-{max_version}"));
    std::fs::create_dir_all(&target).unwrap();
    for entry in std::fs::read_dir(&source).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(version) = name
            .strip_prefix('0')
            .and_then(|rest| rest.split('_').next())
            .and_then(|digits| digits.parse::<u64>().ok())
        else {
            continue;
        };
        if version <= max_version {
            std::fs::copy(entry.path(), target.join(&name)).unwrap();
        }
    }
    sqlx::migrate::Migrator::new(target).await.unwrap()
}

#[tokio::test]
async fn migration_0035_moves_cached_user_books_into_account_scoped_rows() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("exoshelf.db");
    let fixture = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true),
        )
        .await
        .unwrap();
    migrator_through(tmp.path(), 34)
        .await
        .run(&fixture)
        .await
        .unwrap();

    // One durable book with a match row that carries a cached user book.
    sqlx::query(
        "INSERT INTO book_records (uid, title, metadata_state) \
         VALUES ('00000000000000000000000000000abc', 'Old Book', 'available')",
    )
    .execute(&fixture)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, user_book) \
         VALUES ('00000000000000000000000000000abc', 'hardcover', 11, '{}', ?1)",
    )
    .bind(r#"{"rating":4.5,"status":"reading","removedOnSite":true}"#)
    .execute(&fixture)
    .await
    .unwrap();
    // A match row without a cached user book stays behind untouched.
    sqlx::query(
        "INSERT INTO book_records (uid, title, metadata_state) \
         VALUES ('00000000000000000000000000000def', 'Other Book', 'available')",
    )
    .execute(&fixture)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts) \
         VALUES ('00000000000000000000000000000def', 'hardcover', 12, '{}')",
    )
    .execute(&fixture)
    .await
    .unwrap();
    fixture.close().await;

    let (pool, recovery) = init_pool_recovering(&db_path).await.unwrap();
    assert!(recovery.is_none());

    let moved: (i64, String) = sqlx::query_as(
        "SELECT account_id, user_book FROM provider_user_book_cache \
         WHERE book_uid = '00000000000000000000000000000abc' AND provider = 'hardcover'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(moved.0, 0, "pre-verification rows arrive as unowned");
    assert_eq!(
        moved.1,
        r#"{"rating":4.5,"status":"reading","removedOnSite":true}"#
    );
    let dropped: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('provider_match_cache') WHERE name = 'user_book'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(dropped, 0, "the match table keeps only book-level data");
    let plain: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_user_book_cache \
         WHERE book_uid = '00000000000000000000000000000def'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(plain, 0, "a match without a cached entry moves nothing");
    let matches: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_match_cache WHERE provider = 'hardcover'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(matches, 2, "the book-level matches survive");
}
