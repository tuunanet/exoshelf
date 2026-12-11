//! Cover-reference relocation: heal `cover_path` rows after the data dir
//! moves. The artwork cache is flat and content-addressed, so a cover's
//! identity is its file name; the full path stored in the rows is whatever
//! directory the database lived in when the cover was written. When that
//! directory changes behind the database's back — a snap refresh copying the
//! data forward into a new per-revision dir being the shipped case
//! (tuxbooks-osvs) — every stored path goes stale, and the startup sweep then
//! reads the relocated files as unreferenced and deletes them. Relocation
//! rewrites each stale row to the current directory when the referenced file
//! name exists there, strictly before the sweep runs.
//!
//! Only rows whose parent directory is a `covers` dir are rewritten, and
//! every rewrite in this module — relocation, rebinding to regenerated
//! names, override clearing — is scoped that way: covers always live in the
//! cache (`set_book_cover` copies custom images in), so a reference pointing
//! elsewhere is not this cache's row to heal, and rewriting it could steal
//! an unrelated file that happens to share a name.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use sqlx::SqlitePool;

use crate::error::AppError;

/// Every table carrying a `cover_path` column. `book_metadata_overrides`
/// feeds `recompute_effective`, so a stale override would resurrect a stale
/// path into the effective rows after healing; `provider_match_cache` holds a
/// stored match's cover, which no book row references.
const COVER_PATH_TABLES: [&str; 5] = [
    "books",
    "book_records",
    "book_source_metadata",
    "book_metadata_overrides",
    "provider_match_cache",
];

/// True when `stored` points into a `covers` directory — this module's rows.
fn is_cache_reference(stored: &str, covers_dir: &Path) -> bool {
    match (
        Path::new(stored).parent().and_then(|p| p.file_name()),
        covers_dir.file_name(),
    ) {
        (Some(parent), Some(cache)) => parent == cache,
        _ => false,
    }
}

/// Current absolute path string for each file in `covers_dir`, built exactly
/// as the sweep builds its side of the comparison (`entry.path()`), so a
/// healed row matches the sweep's referenced set byte for byte.
fn current_paths_by_name(covers_dir: &Path) -> HashMap<String, String> {
    let mut by_name = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(covers_dir) {
        for entry in entries.flatten() {
            by_name.insert(
                entry.file_name().to_string_lossy().into_owned(),
                entry.path().to_string_lossy().into_owned(),
            );
        }
    }
    by_name
}

/// The rewritten path for `stored`, if it is a stale reference into this
/// cache: the stored parent must be a `covers` dir, the referenced name must
/// exist in the current covers dir, and the stored path must differ.
fn relocation_target(
    stored: &str,
    covers_dir: &Path,
    current: &HashMap<String, String>,
) -> Option<String> {
    let stored_path = Path::new(stored);
    if !is_cache_reference(stored, covers_dir) {
        return None;
    }
    let target = current.get(stored_path.file_name()?.to_str()?)?;
    (target.as_str() != stored).then(|| target.clone())
}

/// Rewrite every stale `cover_path` row into `covers_dir`. Returns the number
/// of rows updated. Rows are independent and the pass is idempotent, so it
/// runs without a transaction; a partially applied pass heals fully at the
/// next startup.
pub async fn relocate_stale_cover_refs(
    pool: &SqlitePool,
    covers_dir: &Path,
) -> Result<u32, AppError> {
    let current = current_paths_by_name(covers_dir);
    if current.is_empty() {
        return Ok(0);
    }
    let mut updated = 0u32;
    for table in COVER_PATH_TABLES {
        let stored: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT cover_path FROM {table} WHERE cover_path IS NOT NULL"
        ))
        .fetch_all(pool)
        .await?;
        for old in stored {
            let Some(new) = relocation_target(&old, covers_dir, &current) else {
                continue;
            };
            let rows = sqlx::query(&format!(
                "UPDATE {table} SET cover_path = ?1 WHERE cover_path = ?2"
            ))
            .bind(&new)
            .bind(&old)
            .execute(pool)
            .await?
            .rows_affected();
            updated += u32::try_from(rows).unwrap_or(0);
        }
    }
    Ok(updated)
}

/// A cover reference whose file name is missing from the cache, paired with
/// a book file that can regenerate it.
pub struct MissingCoverSource {
    /// File name the rows reference but the cache lacks.
    pub name: String,
    /// A source book whose rows reference the name (first seen wins).
    pub book_file: String,
}

/// References into `covers_dir` whose file name is absent, deduplicated by
/// file name with one representative source book each: regeneration runs
/// per name, and one rebuilt file serves every row that references it.
pub async fn list_missing_cover_sources(
    pool: &SqlitePool,
    covers_dir: &Path,
) -> Result<Vec<MissingCoverSource>, AppError> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT cover_path, path FROM books WHERE cover_path IS NOT NULL")
            .fetch_all(pool)
            .await?;
    let on_disk: HashSet<String> = std::fs::read_dir(covers_dir)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    let mut by_name: HashMap<String, String> = HashMap::new();
    for (cover, book_file) in rows {
        if !is_cache_reference(&cover, covers_dir) {
            continue;
        }
        let Some(name) = Path::new(&cover).file_name() else {
            continue;
        };
        by_name
            .entry(name.to_string_lossy().into_owned())
            .or_insert(book_file);
    }
    Ok(by_name
        .into_iter()
        .filter(|(name, _)| !on_disk.contains(name))
        .map(|(name, book_file)| MissingCoverSource { name, book_file })
        .collect())
}

/// Rebind every row referencing the file name `from` — a cache name that
/// no longer exists — to the regenerated path `to`. Regeneration derives a
/// content-addressed name that can differ from the swept one, so the rows
/// must move across names, not just prefixes.
pub async fn rebind_cover_name(
    pool: &SqlitePool,
    covers_dir: &Path,
    from: &str,
    to: &str,
) -> Result<u32, AppError> {
    let mut updated = 0u32;
    for table in COVER_PATH_TABLES {
        let stored: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT cover_path FROM {table} WHERE cover_path IS NOT NULL"
        ))
        .fetch_all(pool)
        .await?;
        for old in stored {
            if !is_cache_reference(&old, covers_dir) {
                continue;
            }
            let Some(name) = Path::new(&old).file_name() else {
                continue;
            };
            if name.to_string_lossy() != from {
                continue;
            }
            let rows = sqlx::query(&format!(
                "UPDATE {table} SET cover_path = ?1 WHERE cover_path = ?2"
            ))
            .bind(to)
            .bind(&old)
            .execute(pool)
            .await?
            .rows_affected();
            updated += u32::try_from(rows).unwrap_or(0);
        }
    }
    Ok(updated)
}

/// Clear `cover_path` overrides whose file no longer exists in the cache
/// (NULL = inherit the source cover), so a dangling custom-cover override
/// cannot pin a book to a permanent miss.
pub async fn clear_missing_cover_overrides(
    pool: &SqlitePool,
    covers_dir: &Path,
) -> Result<u32, AppError> {
    let stored: Vec<String> = sqlx::query_scalar(
        "SELECT cover_path FROM book_metadata_overrides WHERE cover_path IS NOT NULL",
    )
    .fetch_all(pool)
    .await?;
    let mut cleared = 0u32;
    for cover in stored {
        if !is_cache_reference(&cover, covers_dir) {
            continue;
        }
        let Some(name) = Path::new(&cover).file_name() else {
            continue;
        };
        if covers_dir.join(name.to_string_lossy().as_ref()).is_file() {
            continue;
        }
        let rows = sqlx::query(
            "UPDATE book_metadata_overrides SET cover_path = NULL WHERE cover_path = ?1",
        )
        .bind(&cover)
        .execute(pool)
        .await?
        .rows_affected();
        cleared += u32::try_from(rows).unwrap_or(0);
    }
    Ok(cleared)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::init_pool;
    use crate::domain::NewBook;
    use crate::repository::{books, metadata};
    use std::path::PathBuf;

    fn sample(path: &str, cover: Option<String>) -> NewBook {
        NewBook {
            path: path.into(),
            title: "T".into(),
            subtitle: None,
            author: None,
            authors: Vec::new(),
            subjects: Vec::new(),
            publisher: None,
            language: Some("en".into()),
            isbn: None,
            description: None,
            cover_path: cover,
            publication_date: None,
            series: None,
            series_index: None,
            file_size: 10,
            file_mtime: 1,
        }
    }

    async fn setup(dir: &Path) -> sqlx::SqlitePool {
        std::fs::create_dir_all(dir).unwrap();
        init_pool(&dir.join("t.db")).await.unwrap()
    }

    fn covers_dir_at(dir: &Path) -> PathBuf {
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        covers
    }

    /// Seed the shipped breakage: the DB and the cache were copied forward
    /// into a new data dir while every row still points at the old prefix.
    async fn seed_stale_state(pool: &sqlx::SqlitePool, covers: &Path, name: &str) -> i64 {
        let stale = format!("/old-library/covers/{name}");
        std::fs::write(covers.join(name), b"img").unwrap();
        let id = books::insert_book(pool, &sample("/a.epub", Some(stale.clone())))
            .await
            .unwrap();
        metadata::upsert_source_metadata(pool, id, &sample("/a.epub", Some(stale.clone())))
            .await
            .unwrap();
        // The import trigger already mirrors the file row's cover into the
        // durable record; force the stale prefix explicitly either way.
        sqlx::query("UPDATE book_records SET cover_path = ?1")
            .bind(&stale)
            .execute(pool)
            .await
            .unwrap();
        let uid = metadata::book_uid_for_id(pool, id).await.unwrap().unwrap();
        metadata::upsert_overrides(
            pool,
            &uid,
            &metadata::OverrideRow {
                cover_path: Some(stale),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        id
    }

    async fn stale_count(pool: &sqlx::SqlitePool, name: &str) -> usize {
        let pattern = format!("/old-library/covers/{name}");
        let mut total = 0usize;
        for table in COVER_PATH_TABLES {
            total += sqlx::query_scalar::<_, i64>(&format!(
                "SELECT count(*) FROM {table} WHERE cover_path = ?1"
            ))
            .bind(&pattern)
            .fetch_one(pool)
            .await
            .unwrap() as usize;
        }
        total
    }

    #[tokio::test]
    async fn relocates_stale_rows_across_all_reference_tables() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        seed_stale_state(&pool, &covers, "kept.png").await;

        let relocated = relocate_stale_cover_refs(&pool, &covers).await.unwrap();

        assert_eq!(relocated, 4);
        assert_eq!(stale_count(&pool, "kept.png").await, 0);
        let healed: Option<String> =
            sqlx::query_scalar("SELECT cover_path FROM books WHERE path = '/a.epub'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            healed.as_deref(),
            Some(covers.join("kept.png").to_str().unwrap())
        );
    }

    #[tokio::test]
    async fn relocation_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        seed_stale_state(&pool, &covers, "kept.png").await;

        assert_eq!(relocate_stale_cover_refs(&pool, &covers).await.unwrap(), 4);
        assert_eq!(relocate_stale_cover_refs(&pool, &covers).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn leaves_paths_outside_the_covers_cache_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        // Same file name exists in the cache, but the row points at a
        // user's own folder — never steal it.
        std::fs::write(covers.join("kept.png"), b"img").unwrap();
        books::insert_book(
            &pool,
            &sample("/b.epub", Some("/home/u/pics/kept.png".into())),
        )
        .await
        .unwrap();

        let relocated = relocate_stale_cover_refs(&pool, &covers).await.unwrap();

        assert_eq!(relocated, 0);
        let row: Option<String> =
            sqlx::query_scalar("SELECT cover_path FROM books WHERE path = '/b.epub'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row.as_deref(), Some("/home/u/pics/kept.png"));
    }

    #[tokio::test]
    async fn missing_covers_dir_relocates_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = setup(tmp.path()).await;
        books::insert_book(
            &pool,
            &sample("/a.epub", Some("/old-library/covers/x.png".into())),
        )
        .await
        .unwrap();

        assert_eq!(
            relocate_stale_cover_refs(&pool, &tmp.path().join("nope"))
                .await
                .unwrap(),
            0
        );
    }
}
