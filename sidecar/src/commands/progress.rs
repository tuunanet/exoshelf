use serde::Deserialize;

use crate::commands::emit_book_changed;
use crate::domain::{ProgressUpdate, ReadingProgress};
use crate::error::AppError;
use crate::repository::books;
use crate::repository::reading_progress::{get_progress, mark_finished, upsert_progress};
use crate::rpc::EventEmitter;
use crate::AppState;

/// Wire shape of a reading-progress update. Fields are optional so each
/// format writes only what it tracks (EPUB: Readium locator columns, with
/// `cfi`/`chapterHref` kept as foliate-era provenance; PDF: page number);
/// `progressPercent` is the coarse shell position. The engine-locator
/// columns are preserved server-side when a save omits them.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressInput {
    pub chapter_href: Option<String>,
    pub cfi: Option<String>,
    pub character_offset: Option<i64>,
    pub page_number: Option<i64>,
    pub scroll_offset: Option<f64>,
    pub progress_percent: Option<f64>,
    pub locator: Option<String>,
    pub progression: Option<f64>,
    pub locations: Option<String>,
    pub engine: Option<String>,
    pub schema_version: Option<i64>,
}

impl From<ProgressInput> for ProgressUpdate {
    fn from(input: ProgressInput) -> Self {
        ProgressUpdate {
            chapter_href: input.chapter_href,
            cfi: input.cfi,
            character_offset: input.character_offset,
            page_number: input.page_number,
            scroll_offset: input.scroll_offset,
            progress_percent: input.progress_percent,
            locator: input.locator,
            progression: input.progression,
            locations: input.locations,
            engine: input.engine,
            schema_version: input.schema_version,
        }
    }
}

/// Persist (upsert) where the user stopped reading a book. Emits
/// `library-changed` so the grid and list progress bars reflect the save
/// immediately — reading progress is exposed on the book row itself, so
/// without the event the UI stays stale until the next restart.
/// A local page turn is the only thing that queues a provider update; an
/// absent book has no file row and the queue write is skipped. Each written
/// queue row is announced so the adapter can drain it.
pub async fn save_reading_progress(
    state: &AppState,
    events: &EventEmitter,
    book_id: i64,
    progress: ProgressInput,
) -> Result<(), AppError> {
    let update: crate::domain::ProgressUpdate = progress.into();
    let percent = update.progress_percent;
    upsert_progress(&state.db, book_id, &update).await?;
    let providers =
        crate::services::providers::queue_page_turn(&state.db, book_id, percent).await?;
    if !providers.is_empty() {
        if let Some(book_uid) =
            crate::repository::metadata::book_uid_for_id(&state.db, book_id).await?
        {
            emit_progress_queued(events, &book_uid, &providers, percent.unwrap_or(0.0), false);
        }
    }
    emit_book_changed(state, events, book_id).await
}

fn emit_progress_queued(
    events: &EventEmitter,
    book_uid: &str,
    providers: &[String],
    progress_percent: f64,
    finished: bool,
) {
    for provider in providers {
        events.emit(
            "provider-progress-queued",
            &serde_json::json!({
                "bookUid": book_uid,
                "provider": provider,
                "progressPercent": progress_percent,
                "finished": finished,
            }),
        );
    }
}

/// Load the stored reading position for a book, if any.
pub async fn get_reading_progress(
    state: &AppState,
    book_id: i64,
) -> Result<Option<ReadingProgress>, AppError> {
    get_progress(&state.db, book_id).await
}

/// Flag a book as finished (milestone 10). Sets `progress_percent = 100`
/// while preserving the stored position, so the book lands in the
/// "Finished" section but still resumes where reading stopped. The local
/// finish also queues a 100% page-turn, announced with `finished: true` so
/// the adapter sends the last page and the Read status at once.
pub async fn mark_book_finished(
    state: &AppState,
    events: &EventEmitter,
    book_id: i64,
) -> Result<(), AppError> {
    mark_finished(&state.db, book_id).await?;
    let providers =
        crate::services::providers::queue_page_turn(&state.db, book_id, Some(100.0)).await?;
    if !providers.is_empty() {
        if let Some(book_uid) =
            crate::repository::metadata::book_uid_for_id(&state.db, book_id).await?
        {
            emit_progress_queued(events, &book_uid, &providers, 100.0, true);
        }
    }
    emit_book_changed(state, events, book_id).await
}

/// Record that a reading session started (`last_opened_at`), independent of
/// position saves — a book opened and closed without scrolling still counts
/// as opened. Emits `library-changed` so the detail view and "Recently
/// read" section reflect the session immediately.
pub async fn mark_book_opened(
    state: &AppState,
    events: &EventEmitter,
    book_id: i64,
) -> Result<(), AppError> {
    books::mark_opened(&state.db, book_id).await?;
    emit_book_changed(state, events, book_id).await
}
