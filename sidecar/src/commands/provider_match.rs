//! Matched-edition, miss-cache, and cover-cache commands — the RPC surface
//! the Hardcover adapter and the renderer drive (exoshelf-qcax.3).

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde_json::Value;

use crate::domain::{ProviderMatchState, ProviderUserBookPatch};
use crate::error::AppError;
use crate::services::provider_match;
use crate::AppState;

/// Wire shape of `cache_provider_cover`: the stored artwork-cache path.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedCover {
    pub path: String,
}

/// Read the match answer for one book and provider: the stored match, the
/// "nothing found" stamp, and the reader's remote rating/status.
pub async fn get_provider_match_state(
    state: &AppState,
    book_uid: String,
    provider: String,
) -> Result<ProviderMatchState, AppError> {
    provider_match::get_state(&state.db, &book_uid, &provider).await
}

/// Store an accepted match beside its link. `cover_bytes` is base64 artwork
/// downloaded by the adapter; it is written into the content-addressed cache
/// and its path stored. Accepting clears the "nothing found" stamp.
pub async fn set_provider_match(
    state: &AppState,
    book_uid: String,
    provider: String,
    edition_id: Option<i64>,
    facts: Value,
    cover_bytes: Option<String>,
    cover_media_type: Option<String>,
) -> Result<ProviderMatchState, AppError> {
    let cover = match cover_bytes {
        Some(encoded) => {
            let data = BASE64.decode(&encoded).map_err(|err| {
                AppError::InvalidInput(format!("coverBytes is not base64: {err}"))
            })?;
            let media_type = cover_media_type.unwrap_or_else(|| "image/jpeg".into());
            Some((media_type, data))
        }
        None => None,
    };
    provider_match::set_match(
        &state.db,
        &crate::covers_dir(&state.db_path),
        &book_uid,
        &provider,
        edition_id,
        &facts,
        cover
            .as_ref()
            .map(|(media_type, data)| (media_type.as_str(), data.as_slice())),
    )
    .await
}

/// Move the stored match to another edition of the same remote book. The id
/// must be in the cached `facts.editions` switch list; nothing else changes.
pub async fn set_provider_match_edition(
    state: &AppState,
    book_uid: String,
    provider: String,
    edition_id: i64,
) -> Result<ProviderMatchState, AppError> {
    provider_match::set_edition(&state.db, &book_uid, &provider, edition_id).await
}

/// Merge the reader's remote rating/status/position into the stored match. A
/// field that is absent keeps its stored value; an explicit null clears it.
pub async fn set_provider_match_user_book(
    state: &AppState,
    book_uid: String,
    provider: String,
    patch: ProviderUserBookPatch,
    expected_hardcover_book_id: Option<i64>,
) -> Result<ProviderMatchState, AppError> {
    provider_match::set_user_book(
        &state.db,
        &book_uid,
        &provider,
        patch,
        expected_hardcover_book_id,
    )
    .await
}

/// Sign-out forgets the account-specific cache: null every cached user book
/// for the provider and keep the links and catalog facts (adapter-internal
/// command, not part of the renderer allowlist).
pub async fn clear_provider_match_account_cache(
    state: &AppState,
    provider: String,
) -> Result<(), AppError> {
    provider_match::clear_account_cache(&state.db, &provider).await
}

/// Stamp a "nothing found" answer with the sidecar clock so auto-match stays
/// quiet for 30 days. A network failure must never reach this command.
pub async fn record_provider_match_miss(
    state: &AppState,
    book_uid: String,
    provider: String,
) -> Result<(), AppError> {
    provider_match::record_miss(&state.db, &book_uid, &provider).await
}

/// Write downloaded candidate artwork into the cache with no database
/// reference: it is transient, and the startup sweep removes it together with
/// the adapter memo that dies in the same restart.
pub async fn cache_provider_cover(
    state: &AppState,
    bytes: String,
    media_type: String,
) -> Result<CachedCover, AppError> {
    let data = BASE64
        .decode(&bytes)
        .map_err(|err| AppError::InvalidInput(format!("bytes is not base64: {err}")))?;
    let covers_dir = crate::covers_dir(&state.db_path);
    let path = provider_match::store_cover(&covers_dir, &media_type, &data)?;
    Ok(CachedCover { path })
}
