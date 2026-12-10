//! Matched-edition storage beside the provider links: cover writes into the
//! artwork cache, edition validation against the cached facts, the reader's
//! rating/status merge, and the "nothing found" stamp that gates auto-match
//! for 30 days (tuxbooks-qcax.3).

use std::path::Path;

use serde_json::Value;
use sqlx::SqlitePool;

use crate::domain::{ProviderMatchState, ProviderUserBook};
use crate::error::AppError;
use crate::repository::provider_match as repo;

/// The stored match answer for one book and provider, with the miss stamp
/// filled in. An unmatched book answers with an all-null state rather than an
/// error: "no match yet" is the normal opening state of the detail page.
pub async fn get_state(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<ProviderMatchState, AppError> {
    Ok(ProviderMatchState {
        matched: repo::get_match(pool, book_uid, provider).await?,
        miss_checked_at: repo::get_miss_checked_at(pool, book_uid, provider).await?,
        user_book: repo::get_user_book(pool, book_uid, provider).await?,
    })
}

/// Replace the stored match for an accepted link. `cover` is the downloaded
/// artwork as `(media_type, bytes)`; when given it is written into the
/// content-addressed cache and its path stored, and any previous cover is
/// dropped with the old snapshot. Accepting a match also clears the "nothing
/// found" stamp, so the book can be matched again later.
pub async fn set_match(
    pool: &SqlitePool,
    covers_dir: &Path,
    book_uid: &str,
    provider: &str,
    edition_id: Option<i64>,
    facts: &Value,
    cover: Option<(&str, &[u8])>,
) -> Result<ProviderMatchState, AppError> {
    if crate::repository::books::durable_id_for_uid(pool, book_uid)
        .await?
        .is_none()
    {
        return Err(AppError::NotFound);
    }
    let cover_path = match cover {
        Some((media_type, bytes)) => {
            std::fs::create_dir_all(covers_dir)?;
            let stored =
                crate::services::book_importer::write_cover_bytes(media_type, bytes, covers_dir)?
                    .ok_or_else(|| AppError::InvalidInput("cover image was empty".into()))?;
            Some(stored)
        }
        None => None,
    };
    repo::upsert_match(
        pool,
        book_uid,
        provider,
        edition_id,
        &facts.to_string(),
        cover_path.as_deref(),
    )
    .await?;
    repo::delete_miss(pool, book_uid, provider).await?;
    get_state(pool, book_uid, provider).await
}

/// Move the match to another edition. The switch list is the cached
/// `facts.editions` array, so an id outside it is rejected and nothing is
/// written; the remote book id never changes with the edition.
pub async fn set_edition(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    edition_id: i64,
) -> Result<ProviderMatchState, AppError> {
    let current = repo::get_match(pool, book_uid, provider)
        .await?
        .ok_or(AppError::NotFound)?;
    if !edition_listed(&current.facts, edition_id) {
        return Err(AppError::InvalidInput(format!(
            "edition {edition_id} is not in the cached edition list"
        )));
    }
    if !repo::update_edition(pool, book_uid, provider, edition_id).await? {
        return Err(AppError::NotFound);
    }
    get_state(pool, book_uid, provider).await
}

/// True when `facts.editions` carries `edition_id` — the audiobook-free
/// switch list the section renders.
fn edition_listed(facts: &Value, edition_id: i64) -> bool {
    facts
        .get("editions")
        .and_then(Value::as_array)
        .is_some_and(|editions| {
            editions
                .iter()
                .any(|edition| edition.get("id").and_then(Value::as_i64) == Some(edition_id))
        })
}

/// Merge the reader's remote rating/status into the stored match. `None`
/// leaves a field as it is, `Some(None)` clears it, `Some(Some(value))`
/// writes it — the shape that lets a rating write leave a status read alone.
pub async fn set_user_book(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    rating: Option<Option<f64>>,
    status: Option<Option<String>>,
) -> Result<ProviderMatchState, AppError> {
    let mut user_book = repo::get_user_book(pool, book_uid, provider)
        .await?
        .unwrap_or(ProviderUserBook {
            rating: None,
            status: None,
        });
    if let Some(rating) = rating {
        user_book.rating = rating;
    }
    if let Some(status) = status {
        user_book.status = status;
    }
    let stored = serde_json::to_string(&user_book)
        .map_err(|err| AppError::InvalidInput(format!("user book is not serializable: {err}")))?;
    if !repo::update_user_book(pool, book_uid, provider, &stored).await? {
        return Err(AppError::NotFound);
    }
    get_state(pool, book_uid, provider).await
}

/// Stamp "nothing found" with the sidecar clock. A book that is already gone
/// stamps nothing: there is no match to stay quiet for.
pub async fn record_miss(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<(), AppError> {
    repo::upsert_miss(pool, book_uid, provider).await?;
    Ok(())
}

/// The manual-unlink half of the contract: the stored match goes away with
/// the link and a fresh miss keeps auto-match quiet for the TTL, so Unlink
/// does not immediately re-link the book.
pub async fn clear_match_and_record_miss(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<(), AppError> {
    repo::delete_match(pool, book_uid, provider).await?;
    repo::upsert_miss(pool, book_uid, provider).await?;
    Ok(())
}
