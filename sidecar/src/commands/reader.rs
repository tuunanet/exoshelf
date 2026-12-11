use base64::Engine;

use crate::error::AppError;
use crate::rpc::EventEmitter;
use crate::AppState;

/// Raw bytes of a stored book's source file, consumed by the frontend reader
/// engines (PDFium-WASM for PDF, Readium for EPUB) via the `exoshelf://`
/// protocol. An optional byte range backs HTTP-style Range requests so large
/// documents are read incrementally; with no range the whole file is served.
/// The response carries base64 data plus the file's total size and the
/// offset the slice starts at.
pub async fn get_book_bytes(
    state: &AppState,
    book_id: i64,
    offset: Option<u64>,
    length: Option<u64>,
) -> Result<GetBookBytesResult, AppError> {
    let (data, total) = match (offset, length) {
        (Some(offset), Some(length)) => {
            crate::services::reader::load_book_file_range(&state.db, book_id, offset, length)
                .await?
        }
        _ => {
            let bytes = crate::services::reader::load_book_file(&state.db, book_id).await?;
            let total = bytes.len() as u64;
            (bytes, total)
        }
    };
    Ok(GetBookBytesResult {
        data: base64::engine::general_purpose::STANDARD.encode(&data),
        offset: offset.unwrap_or(0),
        total,
    })
}

/// Wire shape of a (possibly ranged) book-bytes response.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetBookBytesResult {
    pub data: String,
    pub offset: u64,
    pub total: u64,
}

/// The page count of a book's local PDF for the section's "Your file: N
/// pages" row: `null` for a non-PDF, a missing file, or a file the parser
/// rejects. The renderer memoizes the number per mount.
pub async fn count_book_pages(
    state: &AppState,
    book_uid: String,
) -> Result<Option<PageCount>, AppError> {
    let pages = crate::services::reader::count_book_pages(&state.db, &book_uid).await?;
    Ok(pages.map(|page_count| PageCount { page_count }))
}

/// Wire shape of `count_book_pages`.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCount {
    pub page_count: usize,
}

/// The Readium reading session for a stored EPUB: the webpub manifest and
/// the positions list, parsed server-side (the renderer never touches ZIP
/// archives). Served as `manifest.json` / `positions.json` on the
/// publication base URL of the `exoshelf://` protocol.
pub async fn get_epub_session(
    state: &AppState,
    book_id: i64,
) -> Result<GetEpubSessionResult, AppError> {
    let session = crate::services::reader::load_epub_session(&state.db, book_id).await?;
    let manifest = serde_json::from_str(&session.manifest_json)
        .map_err(|e| AppError::InvalidInput(format!("manifest is not valid JSON: {e}")))?;
    let positions = serde_json::from_str(&session.positions_json)
        .map_err(|e| AppError::InvalidInput(format!("positions are not valid JSON: {e}")))?;
    Ok(GetEpubSessionResult {
        manifest,
        positions,
    })
}

/// Wire shape of the EPUB reading session (deserialized RWPM + positions).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetEpubSessionResult {
    pub manifest: serde_json::Value,
    pub positions: serde_json::Value,
}

/// One EPUB ZIP member (chapter document, image, stylesheet, font) plus its
/// media type, consumed by the `exoshelf://` protocol handler for the
/// per-resource requests the Readium navigator makes. An optional byte
/// range slices the decoded member; with no range the whole entry is served.
pub async fn get_book_resource(
    state: &AppState,
    book_id: i64,
    path: &str,
    offset: Option<u64>,
    length: Option<u64>,
) -> Result<GetBookResourceResult, AppError> {
    let (bytes, media_type) =
        crate::services::reader::load_book_resource(&state.db, book_id, path).await?;
    let total = bytes.len() as u64;
    let start = offset.unwrap_or(0).min(total);
    let end = match length {
        Some(length) => (start + length).min(total),
        None => total,
    };
    Ok(GetBookResourceResult {
        data: base64::engine::general_purpose::STANDARD
            .encode(&bytes[start as usize..end as usize]),
        offset: start,
        total,
        media_type: media_type.to_string(),
    })
}

/// Wire shape of a (possibly ranged) EPUB-resource response.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetBookResourceResult {
    pub data: String,
    pub offset: u64,
    pub total: u64,
    pub media_type: String,
}

/// Open-book deferral (ADR 0018 D5): tell the sync engine a book's reader
/// session opened, so file adoption defers while the bytes are on screen.
/// Also announces the open so main can do the per-open Hardcover display
/// read; the renderer receives the same event harmlessly. Best effort: a
/// stale id and a missing sync service (unit-test states) are silently
/// accepted.
pub async fn reader_opened(
    state: &AppState,
    events: &EventEmitter,
    book_id: i64,
) -> Result<(), AppError> {
    let Some(book_uid) = crate::repository::metadata::book_uid_for_id(&state.db, book_id).await?
    else {
        return Ok(());
    };
    if let Some(sync) = state.sync.as_ref() {
        sync.reader_opened(book_uid.clone());
    }
    events.emit("reader-opened", &serde_json::json!({ "bookUid": book_uid }));
    Ok(())
}

/// The close half of open-book deferral: release the session so the next
/// pass may adopt. Also announces the close so the adapter drains any queued
/// turn at once. A stale id is silently accepted — there is nothing to
/// release.
pub async fn reader_closed(
    state: &AppState,
    events: &EventEmitter,
    book_id: i64,
) -> Result<(), AppError> {
    let Some(book_uid) = crate::repository::metadata::book_uid_for_id(&state.db, book_id).await?
    else {
        return Ok(());
    };
    if let Some(sync) = state.sync.as_ref() {
        sync.reader_closed(book_uid.clone());
    }
    events.emit("reader-closed", &serde_json::json!({ "bookUid": book_uid }));
    Ok(())
}
