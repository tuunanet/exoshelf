//! Cover regeneration: rebuild artwork that an earlier sweep deleted.
//! Covers are derived data — the book files that produce them live in the
//! user's library folders and survive data-dir moves. After relocation has
//! healed what it can, names still missing from the cache are regenerated
//! from a source book (EPUB cover extraction or PDFium page render), and
//! the referencing rows follow the new file. Dangling custom-cover
//! overrides are cleared last (NULL = inherit) so the regenerated default
//! shows instead of a permanent miss.
//!
//! Runs inside the startup pass (`artwork_cache::recover_then_sweep_covers`),
//! strictly between relocation and the sweep: regenerated files must exist
//! before the sweep reads the cache.

use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::error::AppError;
use crate::limits::ResourceLimits;
use crate::repository::cover_refs;
use crate::services::book_importer::write_cover_bytes;

/// Regenerations allowed per launch so a large library cannot stall boot;
/// the remainder waits for the next startup.
pub const MAX_REGENERATIONS_PER_LAUNCH: usize = 200;

/// Regenerate cache files for dangling cover references that have a
/// recoverable source, up to `max_regenerations`. Returns the number of
/// names rebuilt. Rows are rebound to the regenerated names and overrides
/// that remain dangling fall back to the source cover.
pub async fn regenerate_missing_covers(
    pool: &SqlitePool,
    covers_dir: &Path,
    library_dirs: &[PathBuf],
    max_regenerations: usize,
) -> Result<u32, AppError> {
    let limits = &ResourceLimits::DEFAULTS;
    let mut sources: Vec<(String, String)> =
        cover_refs::list_missing_cover_sources(pool, covers_dir)
            .await?
            .into_iter()
            .map(|source| (source.name, source.book_file))
            .collect();
    sources.sort();
    let mut regenerated = 0u32;
    for (processed, (name, book_file)) in sources.iter().enumerate() {
        if regenerated as usize == max_regenerations {
            eprintln!(
                "cover recovery: {} name(s) deferred to the next launch",
                sources.len() - processed
            );
            break;
        }
        let source = Path::new(book_file);
        if !source.is_file() {
            continue; // the reconnect flow owns books whose file moved
        }
        let Some((media_type, data)) = extract_cover_bytes(source, library_dirs, limits) else {
            continue;
        };
        let Some(new_path) = write_cover_bytes(&media_type, &data, covers_dir)? else {
            continue;
        };
        cover_refs::rebind_cover_name(pool, covers_dir, name, &new_path).await?;
        regenerated += 1;
    }
    // Same-name references under an old prefix still need the prefix heal;
    // overrides that remain dangling fall back to the source cover.
    cover_refs::relocate_stale_cover_refs(pool, covers_dir).await?;
    cover_refs::clear_missing_cover_overrides(pool, covers_dir).await?;
    Ok(regenerated)
}

/// Cover bytes for one book file: embedded cover for EPUB, page-1 render
/// for PDF. Best-effort by contract — extraction problems skip the book.
fn extract_cover_bytes(
    book_file: &Path,
    library_dirs: &[PathBuf],
    limits: &ResourceLimits,
) -> Option<(String, Vec<u8>)> {
    match book_file
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "epub" => {
            let book = crate::epub::parser::parse_epub(book_file, limits).ok()?;
            let cover = book.cover?;
            Some((cover.media_type, cover.data))
        }
        "pdf" => {
            let bytes =
                crate::pdf::render::render_first_page_cover(book_file, library_dirs, limits)
                    .ok()??;
            Some(("image/png".to_string(), bytes))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::init_pool;
    use crate::domain::NewBook;
    use crate::repository::{books, metadata};
    use std::path::PathBuf;

    fn fixture_book(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("../tests/fixtures/books/{name}"))
    }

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

    fn cover_files(covers_dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(covers_dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn regenerates_missing_cover_from_epub_source() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        let book_file = tmp.path().join("book.epub");
        std::fs::copy(fixture_book("minimal.epub"), &book_file).unwrap();
        books::insert_book(
            &pool,
            &sample(
                book_file.to_str().unwrap(),
                Some("/old-library/covers/deadbeefdeadbeef.png".into()),
            ),
        )
        .await
        .unwrap();

        let regenerated =
            regenerate_missing_covers(&pool, &covers, &crate::pdfium_library_dirs(), 10)
                .await
                .unwrap();

        assert_eq!(regenerated, 1);
        assert_eq!(cover_files(&covers).len(), 1);
        let healed: Option<String> =
            sqlx::query_scalar("SELECT cover_path FROM books WHERE cover_path IS NOT NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        let healed = Path::new(healed.as_deref().unwrap()).to_path_buf();
        assert_eq!(healed.parent(), Some(covers.as_path()));
        assert!(healed.is_file());
    }

    #[tokio::test]
    async fn cap_defers_the_remainder_to_the_next_launch() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        let file_a = tmp.path().join("book-a.epub");
        let file_b = tmp.path().join("book-b.epub");
        std::fs::copy(fixture_book("minimal.epub"), &file_a).unwrap();
        std::fs::copy(fixture_book("minimal.epub"), &file_b).unwrap();
        books::insert_book(
            &pool,
            &sample(
                file_a.to_str().unwrap(),
                Some("/old-library/covers/aaaa.png".into()),
            ),
        )
        .await
        .unwrap();
        books::insert_book(
            &pool,
            &sample(
                file_b.to_str().unwrap(),
                Some("/old-library/covers/bbbb.png".into()),
            ),
        )
        .await
        .unwrap();

        assert_eq!(
            regenerate_missing_covers(&pool, &covers, &crate::pdfium_library_dirs(), 1)
                .await
                .unwrap(),
            1
        );
        assert_eq!(cover_files(&covers).len(), 1);
        // The next launch finishes the remainder. Both names hold identical
        // cover bytes, so they share one content-addressed file.
        assert_eq!(
            regenerate_missing_covers(&pool, &covers, &crate::pdfium_library_dirs(), 10)
                .await
                .unwrap(),
            1
        );
        assert_eq!(cover_files(&covers).len(), 1);
        assert!(cover_refs::list_missing_cover_sources(&pool, &covers)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn missing_source_file_is_skipped_without_error() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        books::insert_book(
            &pool,
            &sample(
                "/gone/library/book.epub",
                Some("/old-library/covers/deadbeefdeadbeef.png".into()),
            ),
        )
        .await
        .unwrap();

        assert_eq!(
            regenerate_missing_covers(&pool, &covers, &crate::pdfium_library_dirs(), 10)
                .await
                .unwrap(),
            0
        );
        assert!(cover_files(&covers).is_empty());
    }

    #[tokio::test]
    async fn dangling_override_falls_back_to_the_regenerated_default() {
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        let book_file = tmp.path().join("book.epub");
        std::fs::copy(fixture_book("minimal.epub"), &book_file).unwrap();
        let id = books::insert_book(
            &pool,
            &sample(
                book_file.to_str().unwrap(),
                Some("/old-library/covers/deadbeefdeadbeef.png".into()),
            ),
        )
        .await
        .unwrap();
        let uid = metadata::book_uid_for_id(&pool, id).await.unwrap().unwrap();
        metadata::upsert_overrides(
            &pool,
            &uid,
            &metadata::OverrideRow {
                cover_path: Some("/old-library/covers/custom0000000000.png".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        regenerate_missing_covers(&pool, &covers, &crate::pdfium_library_dirs(), 10)
            .await
            .unwrap();

        // The custom name is unrecoverable, so the override inherits — and
        // the grid shows the regenerated default through the books row.
        let override_cover: Option<String> = sqlx::query_scalar(
            "SELECT cover_path FROM book_metadata_overrides WHERE cover_path IS NOT NULL",
        )
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(override_cover, None);
        let default_cover: Option<String> =
            sqlx::query_scalar("SELECT cover_path FROM books WHERE cover_path IS NOT NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(Path::new(default_cover.as_deref().unwrap()).is_file());
        assert_eq!(cover_files(&covers).len(), 1);
    }

    #[tokio::test]
    async fn regenerates_missing_cover_from_pdf_source_when_pdfium_is_available() {
        let pdfium_dirs = crate::pdfium_library_dirs();
        if !crate::pdf::render::pdfium_is_available(&pdfium_dirs) {
            eprintln!("skipping: no pdfium library fetched (just fetch-pdfium)");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let covers = covers_dir_at(tmp.path());
        let pool = setup(tmp.path()).await;
        let book_file = tmp.path().join("book.pdf");
        std::fs::copy(fixture_book("minimal.pdf"), &book_file).unwrap();
        books::insert_book(
            &pool,
            &sample(
                book_file.to_str().unwrap(),
                Some("/old-library/covers/deadbeefdeadbeef.png".into()),
            ),
        )
        .await
        .unwrap();

        assert_eq!(
            regenerate_missing_covers(&pool, &covers, &pdfium_dirs, 10)
                .await
                .unwrap(),
            1
        );
        assert_eq!(cover_files(&covers).len(), 1);
    }
}
