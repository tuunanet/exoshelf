//! Confirmed cross-edition links (ADR 0014 D9, ticket tuxbooks-ip6.8).
//!
//! Two different editions stay two durable books. Linking them records the
//! relation and nothing else: progress, provider links, annotations, files,
//! collections, and metadata overrides all stay where they are. Moving a
//! provider link between linked editions is a separate, explicit action
//! (ADR 0014 D9 amendment, tuxbooks-qdje.5).

use std::collections::BTreeMap;

use sqlx::SqlitePool;

use crate::domain::{EditionBook, EditionLinkOutcome, ProviderLinkMoveOutcome};
use crate::error::AppError;

use super::provider_match;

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

/// Move every provider link one edition holds onto its linked edition
/// (ADR 0014 D9 amendment, tuxbooks-qdje.5). Each link changes owner with its
/// cached status and its queued page turn, atomically; reading progress,
/// annotations, and files never move. Rejected when the pair is not linked,
/// the source holds no provider link, or the target already tracks the same
/// provider — the user unlinks deliberately instead of overwriting. The whole
/// operation is one transaction: the moved-off edition loses its stored match
/// and gains a fresh miss, and a stale miss on the receiver is dropped, so a
/// mid-move failure can never leave a half-moved tether for auto-match to
/// re-tether, and a moved-back link is not suppressed by an old miss.
pub async fn move_provider_links(
    pool: &SqlitePool,
    source_book_id: i64,
    target_book_id: i64,
) -> Result<ProviderLinkMoveOutcome, AppError> {
    let source = identity(pool, source_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let target = identity(pool, target_book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if source.id == target.id {
        return Err(AppError::InvalidInput(
            "a book cannot move a provider link to itself".into(),
        ));
    }

    let mut tx = pool.begin().await?;

    let linked: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM book_edition_links \
         WHERE (book_uid_a = ?1 AND book_uid_b = ?2) \
            OR (book_uid_a = ?2 AND book_uid_b = ?1)",
    )
    .bind(&source.uid)
    .bind(&target.uid)
    .fetch_optional(&mut *tx)
    .await?;
    if linked.is_none() {
        return Err(AppError::InvalidInput(
            "provider links move between linked editions".into(),
        ));
    }

    let moved_providers: Vec<String> = sqlx::query_scalar(
        "SELECT provider FROM book_provider_links WHERE book_uid = ?1 ORDER BY provider",
    )
    .bind(&source.uid)
    .fetch_all(&mut *tx)
    .await?;
    if moved_providers.is_empty() {
        return Err(AppError::InvalidInput(
            "the source edition has no provider link to move".into(),
        ));
    }

    // Overwriting would drop the target's own remote work, so the caller gets a conflict.
    let conflicting_providers: Vec<String> = sqlx::query_scalar(
        "SELECT s.provider FROM book_provider_links s \
         WHERE s.book_uid = ?1 AND EXISTS ( \
             SELECT 1 FROM book_provider_links t \
             WHERE t.book_uid = ?2 AND t.provider = s.provider \
         ) ORDER BY s.provider",
    )
    .bind(&source.uid)
    .bind(&target.uid)
    .fetch_all(&mut *tx)
    .await?;
    if !conflicting_providers.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "this edition already tracks {}; unlink it before moving the provider link",
            conflicting_providers.join(", ")
        )));
    }

    // Queued page turns follow their link: the composite FK has no ON UPDATE cascade.
    let queued: Vec<(String, f64, String)> = sqlx::query_as(
        "SELECT provider, progress_percent, queued_at \
         FROM book_provider_pending_progress WHERE book_uid = ?1",
    )
    .bind(&source.uid)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM book_provider_pending_progress WHERE book_uid = ?1")
        .bind(&source.uid)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE book_provider_links SET book_uid = ?2 WHERE book_uid = ?1")
        .bind(&source.uid)
        .bind(&target.uid)
        .execute(&mut *tx)
        .await?;
    for (provider, progress_percent, queued_at) in queued {
        sqlx::query(
            "INSERT INTO book_provider_pending_progress \
                 (book_uid, provider, progress_percent, queued_at) \
             VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(&target.uid)
        .bind(provider)
        .bind(progress_percent)
        .bind(queued_at)
        .execute(&mut *tx)
        .await?;
    }

    // The tether keeps its stored match: facts, cover reference, and the
    // cached user book travel to the receiver, whose stale miss goes with the
    // arrival. The moved-off edition gains a fresh miss, so auto-match stays
    // quiet.
    for provider in &moved_providers {
        provider_match::move_match(&mut tx, &source.uid, &target.uid, provider).await?;
        provider_match::upsert_miss(&mut *tx, &source.uid, provider).await?;
        provider_match::delete_miss(&mut *tx, &target.uid, provider).await?;
    }

    tx.commit().await?;

    Ok(ProviderLinkMoveOutcome {
        source_book_uid: source.uid,
        target_book_uid: target.uid,
        moved_providers,
    })
}

/// Every edition linked to one durable book, newest activity first. A linked
/// edition with no file row is still listed; `inLibrary` tells the UI which
/// surface it belongs to, the progress join lets a row show where the
/// other edition stands without touching its position, and `providers` says
/// which edition holds a provider link.
pub async fn list_editions(pool: &SqlitePool, book_id: i64) -> Result<Vec<EditionBook>, AppError> {
    let uid = identity(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)?
        .uid;
    let rows = sqlx::query_as::<
        _,
        (
            i64,
            String,
            Option<String>,
            Option<String>,
            bool,
            Option<f64>,
        ),
    >(
        "SELECT br.id, br.uid, br.title, br.author, \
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
    let links: Vec<(String, String)> = sqlx::query_as(
        "SELECT br.uid, pl.provider \
         FROM book_edition_links el \
         JOIN book_records br ON br.uid = CASE \
             WHEN el.book_uid_a = ?1 THEN el.book_uid_b ELSE el.book_uid_a \
         END \
         JOIN book_provider_links pl ON pl.book_uid = br.uid \
         WHERE el.book_uid_a = ?1 OR el.book_uid_b = ?1 \
         ORDER BY pl.provider",
    )
    .bind(&uid)
    .fetch_all(pool)
    .await?;
    let mut providers: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (book_uid, provider) in links {
        providers.entry(book_uid).or_default().push(provider);
    }
    Ok(rows
        .into_iter()
        .map(
            |(id, book_uid, title, author, in_library, progress_percent)| EditionBook {
                providers: providers.remove(&book_uid).unwrap_or_default(),
                id,
                book_uid,
                title,
                author,
                in_library,
                progress_percent,
            },
        )
        .collect())
}
