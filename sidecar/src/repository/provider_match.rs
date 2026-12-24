//! Matched-edition and "nothing found" storage beside the provider links
//! (`provider_match_cache`, `provider_match_miss`; migration 0034), and the
//! account-scoped cache of the reader's remote library entry
//! (`provider_user_book_cache`; migration 0035, exoshelf-8sfi.1).

use sqlx::SqlitePool;

use crate::domain::{ProviderMatch, ProviderUserBook};
use crate::error::AppError;

/// The `sync_meta` key holding the Hardcover account id the device's token
/// was last verified against. Rows in `provider_user_book_cache` are scoped
/// to it; `0` marks held work written before an account was verified.
const META_VERIFIED_ACCOUNT: &str = "hardcover_verified_account_id";

/// The verified Hardcover account id main recorded after a successful `me`
/// read, or `None` while the sign-in is unverified. Unverified sessions trust
/// and write no cached user book, so a different account's rows can never
/// surface (exoshelf-8sfi.1).
async fn verified_account_id(pool: &SqlitePool) -> Result<Option<i64>, AppError> {
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM sync_meta WHERE key = ?1")
        .bind(META_VERIFIED_ACCOUNT)
        .fetch_optional(pool)
        .await?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed.parse::<i64>() {
        Ok(id) if id > 0 => Ok(Some(id)),
        _ => Ok(None),
    }
}

/// The stored match row for one book and provider, or `None` when the book
/// has no match yet. `facts` is the JSON text the adapter stored.
pub async fn get_match(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<Option<ProviderMatch>, AppError> {
    let row: Option<(Option<i64>, String, Option<String>)> = sqlx::query_as(
        "SELECT edition_id, facts, cover_path FROM provider_match_cache \
         WHERE book_uid = ?1 AND provider = ?2",
    )
    .bind(book_uid)
    .bind(provider)
    .fetch_optional(pool)
    .await?;
    let Some((edition_id, facts, cover_path)) = row else {
        return Ok(None);
    };
    let facts: serde_json::Value = serde_json::from_str(&facts)
        .map_err(|err| AppError::InvalidInput(format!("stored match facts are not JSON: {err}")))?;
    Ok(Some(ProviderMatch {
        edition_id,
        facts,
        cover_path,
    }))
}

pub async fn hardcover_book_id(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<Option<i64>, AppError> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT l.remote_id, m.facts FROM book_provider_links l \
         JOIN provider_match_cache m ON m.book_uid = l.book_uid AND m.provider = l.provider \
         WHERE l.book_uid = ?1 AND l.provider = ?2",
    )
    .bind(book_uid)
    .bind(provider)
    .fetch_optional(pool)
    .await?;
    let Some((remote_id, facts)) = row else {
        return Ok(None);
    };
    let Ok(link_id) = remote_id.parse::<i64>() else {
        return Ok(None);
    };
    let facts: serde_json::Value = serde_json::from_str(&facts)
        .map_err(|err| AppError::InvalidInput(format!("stored match facts are not JSON: {err}")))?;
    let match_id = facts
        .get("hardcoverBookId")
        .and_then(serde_json::Value::as_i64);
    Ok((link_id > 0 && match_id == Some(link_id)).then_some(link_id))
}

/// The reader's cached rating/status for one book and provider, but only for
/// the verified account. Rows from another account, held (unowned) rows, and
/// everything written while the sign-in is unverified stay invisible, so an
/// account switch or a failed sign-out cleanup cannot leak cached personal
/// data across accounts.
pub async fn get_user_book(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<Option<ProviderUserBook>, AppError> {
    let Some(account_id) = verified_account_id(pool).await? else {
        return Ok(None);
    };
    let raw: Option<Option<String>> = sqlx::query_scalar(
        "SELECT user_book FROM provider_user_book_cache \
         WHERE book_uid = ?1 AND provider = ?2 AND account_id = ?3",
    )
    .bind(book_uid)
    .bind(provider)
    .bind(account_id)
    .fetch_optional(pool)
    .await?;
    let Some(Some(raw)) = raw else {
        return Ok(None);
    };
    let user_book: ProviderUserBook = serde_json::from_str(&raw)
        .map_err(|err| AppError::InvalidInput(format!("stored user book is not JSON: {err}")))?;
    Ok(Some(user_book))
}

/// When the last "nothing found" answer was recorded (sidecar clock, RFC
/// 3339), or `None` when no miss is cached.
pub async fn get_miss_checked_at(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
) -> Result<Option<String>, AppError> {
    let checked_at: Option<String> = sqlx::query_scalar(
        "SELECT checked_at FROM provider_match_miss \
         WHERE book_uid = ?1 AND provider = ?2",
    )
    .bind(book_uid)
    .bind(provider)
    .fetch_optional(pool)
    .await?;
    Ok(checked_at)
}

/// Insert or replace the whole match snapshot. `cover_path` replaces any
/// previous cover: an accepted match carries its own artwork, and a failed
/// download means no cover rather than the old book's. Returns `false` when
/// the durable book is gone (the row is never created without it).
pub async fn upsert_match(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    edition_id: Option<i64>,
    facts: &str,
    cover_path: Option<&str>,
) -> Result<bool, AppError> {
    let result = sqlx::query(
        r#"
        INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, cover_path)
        SELECT uid, ?2, ?3, ?4, ?5 FROM book_records WHERE uid = ?1
        ON CONFLICT(book_uid, provider) DO UPDATE SET
            edition_id = excluded.edition_id,
            facts = excluded.facts,
            cover_path = excluded.cover_path,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        "#,
    )
    .bind(book_uid)
    .bind(provider)
    .bind(edition_id)
    .bind(facts)
    .bind(cover_path)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Move the match to another edition and store the facts snapshot with the
/// selected entry in `edition`, so every reader sees the new printing. The
/// remote book id and the rest of the cached facts stay as they are. Returns
/// `false` when there is no match row.
pub async fn update_edition(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    edition_id: i64,
    facts: &str,
) -> Result<bool, AppError> {
    let result = sqlx::query(
        "UPDATE provider_match_cache \
         SET edition_id = ?3, facts = ?4, \
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE book_uid = ?1 AND provider = ?2",
    )
    .bind(book_uid)
    .bind(provider)
    .bind(edition_id)
    .bind(facts)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Store the reader's merged rating/status under the verified account.
/// Returns `false` when there is no match row to attach it to, or while the
/// sign-in is unverified: unverified sessions cache nothing, so a row can
/// never be written under the wrong owner (exoshelf-8sfi.1).
pub async fn update_user_book(
    pool: &SqlitePool,
    book_uid: &str,
    provider: &str,
    user_book: &str,
) -> Result<bool, AppError> {
    let Some(account_id) = verified_account_id(pool).await? else {
        return Ok(false);
    };
    let result = sqlx::query(
        r#"
        INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book)
        SELECT uid, ?2, ?4, ?3 FROM book_records WHERE uid = ?1
          AND EXISTS (SELECT 1 FROM provider_match_cache m
                      WHERE m.book_uid = uid AND m.provider = ?2)
        ON CONFLICT(book_uid, provider, account_id) DO UPDATE SET
            user_book = excluded.user_book,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        "#,
    )
    .bind(book_uid)
    .bind(provider)
    .bind(user_book)
    .bind(account_id)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Adopt the held (unowned) cached user books for one provider: stamp them
/// with the account the reader confirmed on sign-in. A book the confirmed
/// account already has a row for takes the held values, and the unowned rows
/// go away. Returns the number of adopted rows.
pub async fn adopt_user_books(
    pool: &SqlitePool,
    provider: &str,
    account_id: i64,
) -> Result<u64, AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book, updated_at)
        SELECT book_uid, provider, ?2, user_book, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM provider_user_book_cache WHERE provider = ?1 AND account_id = 0
        ON CONFLICT(book_uid, provider, account_id) DO UPDATE SET
            user_book = excluded.user_book,
            updated_at = excluded.updated_at
        "#,
    )
    .bind(provider)
    .bind(account_id)
    .execute(&mut *tx)
    .await?;
    let result =
        sqlx::query("DELETE FROM provider_user_book_cache WHERE provider = ?1 AND account_id = 0")
            .bind(provider)
            .execute(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(result.rows_affected())
}

/// True when the provider still holds work that was written without a
/// verified account: unowned cached entries, or queued page turns waiting
/// under the provider's links. Drives the one-time legacy ownership prompt.
pub async fn has_held_account_work(pool: &SqlitePool, provider: &str) -> Result<bool, AppError> {
    let unowned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM provider_user_book_cache \
         WHERE provider = ?1 AND account_id = 0",
    )
    .bind(provider)
    .fetch_one(pool)
    .await?;
    if unowned > 0 {
        return Ok(true);
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM book_provider_pending_progress p \
         JOIN book_provider_links l ON l.book_uid = p.book_uid AND l.provider = p.provider \
         WHERE l.provider = ?1",
    )
    .bind(provider)
    .fetch_one(pool)
    .await?;
    Ok(pending > 0)
}

/// Forget every cached user book for one provider, leaving the matches, the
/// cached catalog facts, and the provider links in place. Sign-out uses this:
/// the account-specific state goes, the local catalog does not.
pub async fn clear_user_book_for_provider(
    pool: &SqlitePool,
    provider: &str,
) -> Result<bool, AppError> {
    let result = sqlx::query("DELETE FROM provider_user_book_cache WHERE provider = ?1")
        .bind(provider)
        .execute(pool)
        .await?;
    Ok(result.rows_affected() > 0)
}

/// Drop the stored match (and with it the cached cover reference and every
/// account's cached user book rows for the book). Takes a connection so a
/// caller can run it inside its own transaction.
pub async fn delete_match(
    executor: &mut sqlx::SqliteConnection,
    book_uid: &str,
    provider: &str,
) -> Result<bool, AppError> {
    sqlx::query("DELETE FROM provider_user_book_cache WHERE book_uid = ?1 AND provider = ?2")
        .bind(book_uid)
        .bind(provider)
        .execute(&mut *executor)
        .await?;
    let result =
        sqlx::query("DELETE FROM provider_match_cache WHERE book_uid = ?1 AND provider = ?2")
            .bind(book_uid)
            .bind(provider)
            .execute(&mut *executor)
            .await?;
    Ok(result.rows_affected() > 0)
}

/// Move the stored match (facts, cover reference) and every account's cached
/// user book rows from one book to another inside a transaction, replacing a
/// stale receiver row.
pub async fn move_match(
    tx: &mut sqlx::SqliteConnection,
    from_uid: &str,
    to_uid: &str,
    provider: &str,
) -> Result<bool, AppError> {
    sqlx::query("DELETE FROM provider_match_cache WHERE book_uid = ?1 AND provider = ?2")
        .bind(to_uid)
        .bind(provider)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM provider_user_book_cache WHERE book_uid = ?1 AND provider = ?2")
        .bind(to_uid)
        .bind(provider)
        .execute(&mut *tx)
        .await?;
    let result = sqlx::query(
        "UPDATE provider_match_cache SET book_uid = ?1, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE book_uid = ?2 AND provider = ?3",
    )
    .bind(to_uid)
    .bind(from_uid)
    .bind(provider)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE provider_user_book_cache SET book_uid = ?1, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE book_uid = ?2 AND provider = ?3",
    )
    .bind(to_uid)
    .bind(from_uid)
    .bind(provider)
    .execute(&mut *tx)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Record (or refresh) a "nothing found" answer with the sidecar clock.
/// Returns `false` when the durable book is gone, so no orphan row appears.
/// Takes an executor so a caller can run it inside its own transaction.
pub async fn upsert_miss<'e, E>(
    executor: E,
    book_uid: &str,
    provider: &str,
) -> Result<bool, AppError>
where
    E: sqlx::SqliteExecutor<'e>,
{
    let result = sqlx::query(
        r#"
        INSERT INTO provider_match_miss (book_uid, provider, checked_at)
        SELECT uid, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM book_records WHERE uid = ?1
        ON CONFLICT(book_uid, provider) DO UPDATE SET
            checked_at = excluded.checked_at
        "#,
    )
    .bind(book_uid)
    .bind(provider)
    .execute(executor)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Forget the "nothing found" answer; an accepted match opens the book to
/// matching again. Takes an executor so a caller can run it inside its own
/// transaction.
pub async fn delete_miss<'e, E>(
    executor: E,
    book_uid: &str,
    provider: &str,
) -> Result<bool, AppError>
where
    E: sqlx::SqliteExecutor<'e>,
{
    let result =
        sqlx::query("DELETE FROM provider_match_miss WHERE book_uid = ?1 AND provider = ?2")
            .bind(book_uid)
            .bind(provider)
            .execute(executor)
            .await?;
    Ok(result.rows_affected() > 0)
}
