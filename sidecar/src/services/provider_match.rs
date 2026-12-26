//! Matched-edition storage beside the provider links: cover writes into the
//! artwork cache, edition validation against the cached facts, the reader's
//! rating/status merge, and the "nothing found" stamp that gates auto-match
//! for 30 days (exoshelf-qcax.3).

use std::path::Path;

use serde_json::Value;
use sqlx::SqlitePool;

use crate::domain::{ProviderMatchState, ProviderUserBook, ProviderUserBookPatch};
use crate::error::AppError;
use crate::repository::provider_match as repo;

/// Write downloaded cover bytes into the artwork cache and return the stored
/// path. Both the accepted-match cover and the transient candidate cover go
/// through here, so they share one empty-image rule and one create-dir call.
pub fn store_cover(covers_dir: &Path, media_type: &str, bytes: &[u8]) -> Result<String, AppError> {
    std::fs::create_dir_all(covers_dir)?;
    crate::services::book_importer::write_cover_bytes(media_type, bytes, covers_dir)?
        .ok_or_else(|| AppError::InvalidInput("cover image was empty".into()))
}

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
        Some((media_type, bytes)) => Some(store_cover(covers_dir, media_type, bytes)?),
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
    clear_removed_marker(pool, book_uid, provider).await?;
    repo::delete_miss(pool, book_uid, provider).await?;
    get_state(pool, book_uid, provider).await
}

/// Re-matching a book is a deliberate act, so it clears the negative marker
/// that suppressed automatic re-shelving after a site-side removal.
async fn clear_removed_marker(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<(), AppError> {
    let Some(mut user_book) = repo::get_user_book(pool, book_uid, provider).await? else {
        return Ok(());
    };
    if !user_book.removed_on_site {
        return Ok(());
    }
    user_book.removed_on_site = false;
    save_user_book(pool, book_uid, provider, &user_book).await?;
    Ok(())
}

async fn save_user_book(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    user_book: &ProviderUserBook,
) -> Result<bool, AppError> {
    let stored = serde_json::to_string(user_book)
        .map_err(|err| AppError::InvalidInput(format!("user book is not serializable: {err}")))?;
    repo::update_user_book(pool, book_uid, provider, &stored).await
}

/// Move the match to another edition. The switch list is the cached
/// `facts.editions` array, so an id outside it is rejected and nothing is
/// written; the selected entry also becomes `facts.edition`, so the section
/// shows the new printing and every later read agrees. The remote book id
/// never changes with the edition.
pub async fn set_edition(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    edition_id: i64,
) -> Result<ProviderMatchState, AppError> {
    let current = repo::get_match(pool, book_uid, provider)
        .await?
        .ok_or(AppError::NotFound)?;
    let Some(selected) = edition_entry(&current.facts, edition_id) else {
        return Err(AppError::InvalidInput(format!(
            "edition {edition_id} is not in the cached edition list"
        )));
    };
    let mut facts = current.facts.clone();
    facts["edition"] = selected;
    if !repo::update_edition(pool, book_uid, provider, edition_id, &facts.to_string()).await? {
        return Err(AppError::NotFound);
    }
    get_state(pool, book_uid, provider).await
}

/// The `facts.editions` entry for `edition_id` — the audiobook-free switch
/// list the section renders.
fn edition_entry(facts: &Value, edition_id: i64) -> Option<Value> {
    facts
        .get("editions")
        .and_then(Value::as_array)
        .and_then(|editions| {
            editions
                .iter()
                .find(|edition| edition.get("id").and_then(Value::as_i64) == Some(edition_id))
                .cloned()
        })
}

/// Merge the reader's remote rating/status/position into the stored match.
/// The patch is tri-state per field, so a rating write leaves the status read
/// alone and a position write leaves the cached status alone.
pub async fn set_user_book(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    patch: ProviderUserBookPatch,
    expected_hardcover_book_id: Option<i64>,
) -> Result<ProviderMatchState, AppError> {
    let mut user_book = repo::get_user_book(pool, book_uid, provider)
        .await?
        .unwrap_or_default();
    if provider == "hardcover" {
        let current_book_id = repo::hardcover_book_id(pool, book_uid, provider)
            .await?
            .ok_or_else(|| {
                AppError::InvalidInput(
                    "the Hardcover book identity cannot be verified for this cache write".into(),
                )
            })?;
        if expected_hardcover_book_id.is_some_and(|expected| expected != current_book_id) {
            return Err(AppError::InvalidInput(
                "the Hardcover book changed while the cache write was in flight".into(),
            ));
        }
        if user_book.hardcover_book_id != Some(current_book_id) {
            user_book = ProviderUserBook::default();
        }
        user_book.hardcover_book_id = Some(current_book_id);
    }
    if let Some(rating) = patch.rating {
        user_book.rating = rating;
    }
    if let Some(status) = patch.status {
        user_book.status = status;
    }
    if let Some(user_book_id) = patch.user_book_id {
        user_book.user_book_id = user_book_id;
    }
    if let Some(progress) = patch.progress {
        user_book.progress = progress;
    }
    if let Some(progress_pages) = patch.progress_pages {
        user_book.progress_pages = progress_pages;
    }
    if let Some(edition_id) = patch.edition_id {
        user_book.edition_id = edition_id;
    }
    if let Some(removed_on_site) = patch.removed_on_site {
        user_book.removed_on_site = removed_on_site.unwrap_or(false);
    }
    if !save_user_book(pool, book_uid, provider, &user_book).await? {
        return Err(AppError::NotFound);
    }
    get_state(pool, book_uid, provider).await
}

/// Sign-out forgets the account-specific cache: every cached user book for
/// the provider is deleted, while matches, catalog facts, and provider links
/// stay. The next sign-in rereads them from the provider.
pub async fn clear_account_cache(pool: &SqlitePool, provider: &str) -> Result<(), AppError> {
    repo::clear_user_book_for_provider(pool, provider).await?;
    Ok(())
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

/// The manual-unlink half of the contract: the stored match (and the cached
/// account entries) go away with the link and a fresh miss keeps auto-match
/// quiet for the TTL, so Unlink does not immediately re-link the book.
pub async fn clear_match_and_record_miss(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    repo::delete_match(&mut tx, book_uid, provider).await?;
    repo::upsert_miss(&mut *tx, book_uid, provider).await?;
    tx.commit().await?;
    Ok(())
}
