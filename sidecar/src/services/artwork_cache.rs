//! Artwork cache maintenance (ROADMAP milestone 4).
//!
//! Cover images live in a content-addressed cache directory next to the
//! database: identical cover bytes always map to the same file, so books
//! that move, get re-imported, or simply share artwork never duplicate
//! files. The flip side of content addressing is that source changes,
//! removals, and moves leave files behind that no book row references
//! anymore. A sweep deletes exactly those — the cache can grow only while
//! covers are actually referenced.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::error::AppError;
use crate::repository::{books, cover_refs};
use crate::services::cover_recovery;

/// Delete every file in `covers_dir` that no `books.cover_path` row
/// references. This is the invalidation step for a content-addressed cache:
/// when a source's cover changes, the old file simply stops being referenced
/// and is swept at startup (and after book removal). In-progress temp files
/// are unreferenced by construction and collected too. Returns the number of
/// files removed; a file that cannot be deleted is logged and left for the
/// next sweep.
pub async fn sweep_unreferenced_covers(
    pool: &SqlitePool,
    covers_dir: &Path,
) -> Result<u32, AppError> {
    let referenced: HashSet<String> = books::list_cover_paths(pool).await?.into_iter().collect();

    let mut removed = 0u32;
    // A fresh database has no covers directory yet: nothing to sweep.
    let Ok(entries) = std::fs::read_dir(covers_dir) else {
        return Ok(0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let path_str = path.to_string_lossy().into_owned();
        if referenced.contains(&path_str) {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => removed += 1,
            Err(err) => eprintln!("cover sweep: could not remove {}: {err}", path.display()),
        }
    }
    Ok(removed)
}

/// The startup artwork-cache pass: heal stale references, regenerate covers
/// a previous sweep deleted, then sweep. Ordering is the invariant:
/// relocation first so surviving files are referenced again, regeneration
/// second so swept files return before the cache is read for deletion, the
/// sweep last so exactly the unreferenced files are removed. Regeneration
/// re-runs relocation internally to rebind rows to the regenerated names.
/// Returns (relocated, regenerated, removed).
pub async fn recover_then_sweep_covers(
    pool: &SqlitePool,
    covers_dir: &Path,
    library_dirs: &[PathBuf],
) -> Result<(u32, u32, u32), AppError> {
    let relocated = cover_refs::relocate_stale_cover_refs(pool, covers_dir).await?;
    let regenerated = cover_recovery::regenerate_missing_covers(
        pool,
        covers_dir,
        library_dirs,
        cover_recovery::MAX_REGENERATIONS_PER_LAUNCH,
    )
    .await?;
    let removed = sweep_unreferenced_covers(pool, covers_dir).await?;
    Ok((relocated, regenerated, removed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::init_pool;
    use crate::domain::NewBook;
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

    async fn setup(dir: &Path) -> SqlitePool {
        std::fs::create_dir_all(dir).unwrap();
        init_pool(&dir.join("t.db")).await.unwrap()
    }

    fn make_covers_dir(dir: &Path) -> PathBuf {
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        covers
    }

    fn cover_files(covers_dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(covers_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn sweep_removes_only_unreferenced_files() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = make_covers_dir(tmp.path());
        let pool = setup(tmp.path()).await;

        let kept = covers.join("kept.png");
        let orphan = covers.join("orphan.png");
        let temp = covers.join(".tmp-123-0");
        std::fs::write(&kept, b"a").unwrap();
        std::fs::write(&orphan, b"b").unwrap();
        std::fs::write(&temp, b"c").unwrap();

        books::insert_book(
            &pool,
            &sample("/a.epub", Some(kept.to_string_lossy().into_owned())),
        )
        .await
        .unwrap();

        let removed = sweep_unreferenced_covers(&pool, &covers).await.unwrap();

        assert_eq!(removed, 2);
        assert_eq!(cover_files(&covers), vec!["kept.png"]);
    }

    #[tokio::test]
    async fn sweep_keeps_covers_shared_by_two_books() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = make_covers_dir(tmp.path());
        let pool = setup(tmp.path()).await;

        // Two rows legitimately share one content-addressed cover file.
        let shared = covers.join("shared.jpg");
        std::fs::write(&shared, b"a").unwrap();
        let shared_str = shared.to_string_lossy().into_owned();
        books::insert_book(&pool, &sample("/a.epub", Some(shared_str.clone())))
            .await
            .unwrap();
        books::insert_book(&pool, &sample("/b.epub", Some(shared_str.clone())))
            .await
            .unwrap();

        sweep_unreferenced_covers(&pool, &covers).await.unwrap();

        assert_eq!(cover_files(&covers), vec!["shared.jpg"]);
    }

    #[tokio::test]
    async fn sweep_on_missing_dir_sweeps_nothing() {
        // A fresh database has no covers directory yet; startup must not
        // surface that as an error.
        let tmp = tempfile::tempdir().unwrap();
        let pool = setup(tmp.path()).await;
        let removed = sweep_unreferenced_covers(&pool, &tmp.path().join("nope"))
            .await
            .unwrap();
        assert_eq!(removed, 0);
    }

    async fn seed_book_with_stale_cover(pool: &SqlitePool, covers: &Path) {
        let kept = covers.join("kept.png");
        std::fs::write(&kept, b"a").unwrap();
        books::insert_book(
            pool,
            &sample("/a.epub", Some("/old-library/covers/kept.png".into())),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn sweep_alone_deletes_covers_relocated_under_a_stale_prefix() {
        // Tombstone for tuxbooks-osvs: after a snap refresh the rows keep
        // the old data-dir prefix, so the sweep reads every relocated file
        // as an orphan. Relocation must heal the rows before any sweep.
        let tmp = tempfile::tempdir().unwrap();
        let covers = make_covers_dir(tmp.path());
        let pool = setup(tmp.path()).await;
        seed_book_with_stale_cover(&pool, &covers).await;

        let removed = sweep_unreferenced_covers(&pool, &covers).await.unwrap();

        assert_eq!(removed, 1);
        assert!(cover_files(&covers).is_empty());
    }

    #[tokio::test]
    async fn startup_pass_keeps_relocated_covers() {
        // The startup seam (recover_then_sweep_covers), same seed: the fake
        // source book is gone, so regeneration skips it and relocation alone
        // heals the row.
        let tmp = tempfile::tempdir().unwrap();
        let covers = make_covers_dir(tmp.path());
        let pool = setup(tmp.path()).await;
        seed_book_with_stale_cover(&pool, &covers).await;

        let (relocated, regenerated, removed) =
            recover_then_sweep_covers(&pool, &covers, &crate::pdfium_library_dirs())
                .await
                .unwrap();

        assert!(relocated >= 1);
        assert_eq!(regenerated, 0);
        assert_eq!(removed, 0);
        assert_eq!(cover_files(&covers), vec!["kept.png"]);
    }

    #[tokio::test]
    async fn startup_pass_regenerates_swept_covers_from_the_source_book() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = make_covers_dir(tmp.path());
        let pool = setup(tmp.path()).await;
        let book_file = tmp.path().join("book.epub");
        std::fs::copy(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/books/minimal.epub"),
            &book_file,
        )
        .unwrap();
        books::insert_book(
            &pool,
            &sample(
                book_file.to_str().unwrap(),
                Some("/old-library/covers/deadbeefdeadbeef.png".into()),
            ),
        )
        .await
        .unwrap();

        let (_relocated, regenerated, removed) =
            recover_then_sweep_covers(&pool, &covers, &crate::pdfium_library_dirs())
                .await
                .unwrap();

        assert_eq!((regenerated, removed), (1, 0));
        let healed: Option<String> =
            sqlx::query_scalar("SELECT cover_path FROM books WHERE cover_path IS NOT NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(Path::new(healed.as_deref().unwrap()).is_file());
        assert_eq!(cover_files(&covers).len(), 1);
    }
}
