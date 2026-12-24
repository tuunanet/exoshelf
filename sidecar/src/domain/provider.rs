use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// A third-party reading status as the provider reports it. ExoShelf does not
/// grow a second reading-status model: the value is cached on the provider
/// link for display and adapter decisions, while reading progress keeps using
/// `reading_progress` (docs/PROVIDERS.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::Type, Serialize, Deserialize)]
#[sqlx(rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum ProviderReadingStatus {
    WantToRead,
    Reading,
    Paused,
    Finished,
    Dropped,
}

impl ProviderReadingStatus {
    /// Only `Finished` changes ExoShelf' existing progress semantics: it sets
    /// the book to 100%, exactly like `mark_book_finished`.
    pub const fn completes_book(self) -> bool {
        matches!(self, Self::Finished)
    }
}

/// One link between a durable book and the same book on a third-party
/// service. Mirrors `book_provider_links`; `book_uid` is the durable identity,
/// so a link survives every file row leaving the library.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLink {
    pub book_uid: String,
    pub provider: String,
    pub remote_id: String,
    /// The provider's last known reading status; NULL until it reports one.
    pub status: Option<ProviderReadingStatus>,
    pub status_updated_at: Option<DateTime<Utc>>,
    pub linked_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// The matched remote record cached beside a provider link
/// (`provider_match_cache`): the edition the section shows, the facts JSON it
/// renders from, and the cached cover path.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMatch {
    /// The matched edition; NULL when the match names the book but no
    /// particular edition yet.
    pub edition_id: Option<i64>,
    /// The provider facts the section renders (JSON, camelCase).
    pub facts: serde_json::Value,
    /// Absolute path of the downloaded cover in the artwork cache.
    pub cover_path: Option<String>,
}

/// The reader's rating, status, and (read sync) latest position on the
/// provider, cached per account (`provider_user_book_cache`, migration 0035).
/// The position fields default so cached rows written before slice 5 still
/// parse.
#[derive(Debug, Clone, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUserBook {
    pub rating: Option<f64>,
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hardcover_book_id: Option<i64>,
    #[serde(default)]
    pub user_book_id: Option<i64>,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub progress_pages: Option<i64>,
    #[serde(default)]
    pub edition_id: Option<i64>,
    /// The reader removed the book from their Hardcover shelf on site:
    /// automatic progress pushes offer a position but must not re-insert it
    /// until the reader re-shelves it deliberately or re-matches the book
    /// (exoshelf-q46d.7).
    #[serde(default)]
    pub removed_on_site: bool,
}

/// One merge into the cached user book. `None` keeps the stored value;
/// `Some(None)` clears it; `Some(Some(v))` writes it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProviderUserBookPatch {
    pub rating: Option<Option<f64>>,
    pub status: Option<Option<String>>,
    pub user_book_id: Option<Option<i64>>,
    pub progress: Option<Option<f64>>,
    pub progress_pages: Option<Option<i64>>,
    pub edition_id: Option<Option<i64>>,
    pub removed_on_site: Option<Option<bool>>,
}

/// One unsent local page-turn, as the adapter drains it. `queued_at` is the
/// compare-and-delete version token: a newer turn overwrites it, and an ack
/// for the old value must leave the newer row alone.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPendingProgress {
    pub book_uid: String,
    pub provider: String,
    pub progress_percent: f64,
    pub queued_at: String,
}

/// The match answer for one book and provider: what to render, when "nothing
/// found" was last checked (sidecar clock, RFC 3339), and the reader's
/// remote-side state. Wire shape of `get_provider_match_state`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMatchState {
    #[serde(rename = "match")]
    pub matched: Option<ProviderMatch>,
    pub miss_checked_at: Option<String>,
    pub user_book: Option<ProviderUserBook>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardcoverRebuildMatch {
    pub edition_id: Option<i64>,
    pub facts: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardcoverRebuildCachedEntry {
    pub account_id: i64,
    pub user_book: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardcoverRebuildRecord {
    pub book_uid: String,
    pub book_id: i64,
    pub title: String,
    pub progress_percent: Option<f64>,
    pub progress_updated_at: Option<String>,
    pub link: Option<ProviderLink>,
    #[serde(rename = "match")]
    pub matched: Option<HardcoverRebuildMatch>,
    pub cached_entries: Vec<HardcoverRebuildCachedEntry>,
    pub pending_progress: Option<ProviderPendingProgress>,
    pub edition_link_book_uids: Vec<String>,
}
