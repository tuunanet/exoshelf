use crate::domain::{
    HardcoverRebuildRecord, ProviderLink, ProviderPendingProgress, ProviderReadingStatus,
};
use crate::error::AppError;
use crate::repository::providers as provider_repo;
use crate::rpc::EventEmitter;
use crate::services::providers;
use crate::AppState;

/// Read every provider link for one durable book.
pub async fn list_provider_links(
    state: &AppState,
    book_uid: String,
) -> Result<Vec<ProviderLink>, AppError> {
    providers::list_links(&state.db, &book_uid).await
}

/// Create or re-point a provider link for one durable book.
pub async fn link_provider_book(
    state: &AppState,
    book_uid: String,
    provider: String,
    remote_id: String,
) -> Result<ProviderLink, AppError> {
    providers::link_book(&state.db, &book_uid, &provider, &remote_id).await
}

/// Remove one provider link. The remote provider's own history is untouched.
/// The stored match goes with the link, and a fresh "nothing found" stamp
/// keeps auto-match quiet for the TTL after a manual unlink.
pub async fn unlink_provider_book(
    state: &AppState,
    book_uid: String,
    provider: String,
) -> Result<bool, AppError> {
    let removed = providers::unlink_book(&state.db, &book_uid, &provider).await?;
    crate::services::provider_match::clear_match_and_record_miss(
        &state.db,
        &book_uid,
        provider.trim(),
    )
    .await?;
    Ok(removed)
}

/// Accept a provider-side reading status and/or progress update for a book
/// that may have no file. The update lands in durable state and never queues
/// an outgoing page-turn.
pub async fn apply_provider_reading_update(
    state: &AppState,
    book_uid: String,
    provider: String,
    status: Option<ProviderReadingStatus>,
    progress_percent: Option<f64>,
) -> Result<ProviderLink, AppError> {
    providers::apply_remote_update(&state.db, &book_uid, &provider, status, progress_percent).await
}

/// The explicit "Go there": write the provider's percent locally and clear
/// the saved place, then tell both the library and the Hardcover section.
/// This is the only path that applies a remote position, and it never queues
/// a page-turn.
pub async fn move_to_provider_position(
    state: &AppState,
    events: &EventEmitter,
    book_uid: String,
    provider: String,
    progress_percent: f64,
) -> Result<(), AppError> {
    provider_repo::get_link(&state.db, &book_uid, provider.trim())
        .await?
        .ok_or(AppError::NotFound)?;
    let book_id =
        providers::write_provider_position(&state.db, &book_uid, progress_percent).await?;
    crate::commands::emit_book_changed(state, events, book_id).await?;
    events.emit(
        "hardcover-changed",
        &serde_json::json!({ "bookUid": book_uid }),
    );
    Ok(())
}

/// Local evidence for a read-only rebuild preview (internal command).
pub async fn hardcover_rebuild_evidence(
    state: &AppState,
) -> Result<Vec<HardcoverRebuildRecord>, AppError> {
    crate::repository::hardcover_rebuild::list_evidence(&state.db).await
}

/// One queued turn with its version token (internal command).
pub async fn get_pending_provider_progress(
    state: &AppState,
    book_uid: String,
    provider: String,
) -> Result<Option<ProviderPendingProgress>, AppError> {
    provider_repo::get_pending_progress(&state.db, &book_uid, &provider).await
}

/// Every queued turn, for the adapter's startup drain (internal command, not
/// renderer-allowlisted).
pub async fn list_pending_provider_progress(
    state: &AppState,
) -> Result<Vec<ProviderPendingProgress>, AppError> {
    provider_repo::list_pending_progress(&state.db).await
}

/// Acknowledge one sent turn by its version token (internal command).
pub async fn ack_provider_progress(
    state: &AppState,
    book_uid: String,
    provider: String,
    queued_at: String,
) -> Result<bool, AppError> {
    provider_repo::ack_progress(&state.db, &book_uid, &provider, &queued_at).await
}
