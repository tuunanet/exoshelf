//! Confirmed cross-edition links (ADR 0014 D9, ticket tuxbooks-ip6.8).
//!
//! Two different editions stay two durable books. Linking them records the
//! relation and nothing else: progress, provider links, annotations, files,
//! collections, and metadata overrides all stay where they are.

use sqlx::SqlitePool;

use crate::domain::{EditionBook, EditionLinkOutcome};
use crate::error::AppError;

#[derive(Debug, Clone)]
struct BookIdentity {
    id: i64,
    uid: String,
}

async fn identity(pool: &SqlitePool, book_id: i64) -> Result<Option<BookIdentity>, AppError> {
    let row: Option<(i64, String)> =
        sqlx::query_as("SELECT id, uid FROM book_records WHERE id = ?1")
            .bind(book_id)
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(id, uid)| BookIdentity { id, uid }))
}

/// Link two durable books as editions. The operation is atomic: a duplicate
/// link or a missing book changes nothing. `source` and `target` only name the
/// two sides for the outcome; the relation itself is symmetric.
pub async fn link_editions(
    pool: &SqlitePool,
    source_book_id: i64,
    target_book_id: i64,
) -> Result<EditionLinkOutcome, AppError> {
    let source = identity(pool, source_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let target = identity(pool, target_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if source.id == target.id {
        return Err(AppError::InvalidInput(
            "a book cannot be linked as an edition of itself".into(),
        ));
    }

    // One deterministic order: both directions are the same relation, so swapped args duplicate.
    let (uid_a, uid_b) = if source.uid < target.uid {
        (source.uid.as_str(), target.uid.as_str())
    } else {
        (target.uid.as_str(), source.uid.as_str())
    };

    let mut tx = pool.begin().await?;

    let already_linked: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM book_edition_links \
         WHERE (book_uid_a = ?1 AND book_uid_b = ?2) \
            OR (book_uid_a = ?2 AND book_uid_b = ?1)",
    )
    .bind(uid_a)
    .bind(uid_b)
    .fetch_optional(&mut *tx)
    .await?;
    if already_linked.is_some() {
        return Err(AppError::InvalidInput(
            "these books are already linked as editions".into(),
        ));
    }

    sqlx::query("INSERT INTO book_edition_links (book_uid_a, book_uid_b) VALUES (?1, ?2)")
        .bind(uid_a)
        .bind(uid_b)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    Ok(EditionLinkOutcome {
        source_book_id: source.id,
        target_book_id: target.id,
        source_book_uid: source.uid,
        target_book_uid: target.uid,
    })
}

/// Remove the link between two durable books. Only the relation goes: both
/// books keep their identities, files, progress, annotations, and provider
/// links, and they can be linked again afterwards. Unlinking a pair that is
/// not linked changes nothing and is rejected.
pub async fn unlink_editions(
    pool: &SqlitePool,
    source_book_id: i64,
    target_book_id: i64,
) -> Result<(), AppError> {
    let source = identity(pool, source_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let target = identity(pool, target_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if source.id == target.id {
        return Err(AppError::InvalidInput(
            "a book cannot be unlinked from itself".into(),
        ));
    }

    let (uid_a, uid_b) = if source.uid < target.uid {
        (source.uid.as_str(), target.uid.as_str())
    } else {
        (target.uid.as_str(), source.uid.as_str())
    };

    let mut tx = pool.begin().await?;
    let deleted = sqlx::query(
        "DELETE FROM book_edition_links \
         WHERE (book_uid_a = ?1 AND book_uid_b = ?2) \
            OR (book_uid_a = ?2 AND book_uid_b = ?1)",
    )
    .bind(uid_a)
    .bind(uid_b)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;

    if deleted == 0 {
        return Err(AppError::InvalidInput(
            "these books are not linked as editions".into(),
        ));
    }
    Ok(())
}

/// Every edition linked to one durable book, newest activity first. A linked
/// edition with no file row is still listed; `inLibrary` tells the UI which
/// surface it belongs to, and the progress join lets a row show where the
/// other edition stands without touching its position.
pub async fn list_editions(pool: &SqlitePool, book_id: i64) -> Result<Vec<EditionBook>, AppError> {
    let uid = identity(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)?
        .uid;
    let editions = sqlx::query_as::<_, EditionBook>(
        "SELECT br.id, br.uid AS book_uid, br.title, br.author, \
                CASE WHEN EXISTS ( \
                    SELECT 1 FROM books b WHERE b.book_uid = br.uid \
                ) THEN 1 ELSE 0 END AS in_library, \
                rp.progress_percent AS progress_percent \
         FROM book_edition_links el \
         JOIN book_records br ON br.uid = CASE \
             WHEN el.book_uid_a = ?1 THEN el.book_uid_b ELSE el.book_uid_a \
         END \
         LEFT JOIN reading_progress rp ON rp.book_uid = br.uid \
         WHERE el.book_uid_a = ?1 OR el.book_uid_b = ?1 \
         ORDER BY COALESCE(br.last_opened_at, br.created_at) DESC, br.id",
    )
    .bind(&uid)
    .fetch_all(pool)
    .await?;
    Ok(editions)
}
