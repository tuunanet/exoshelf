use serde::Serialize;

/// One durable book linked to another as a different edition of the same
/// work (ADR 0014 D9). The two books keep separate identities, files,
/// progress rows, and annotations; this is a user-confirmed relation, not a
/// merge.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditionBook {
    pub id: i64,
    pub book_uid: String,
    pub title: Option<String>,
    pub author: Option<String>,
    /// Whether the linked edition currently has a file in the library. A
    /// linked edition with no file lives in Reading history.
    pub in_library: bool,
    /// Coarse reading position (0..=100) from the edition's own
    /// `reading_progress` row. NULL = never read. Shown read-only; linking
    /// never copies or moves a position.
    pub progress_percent: Option<f64>,
    /// Provider ids of the links this edition holds (e.g. `hardcover`). A
    /// row's links are what an explicit move can pull onto the open edition.
    pub providers: Vec<String>,
}

/// Result of one confirmed cross-edition link. The link transfers no state;
/// the ids and uids only name the two sides.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditionLinkOutcome {
    pub source_book_id: i64,
    pub target_book_id: i64,
    pub source_book_uid: String,
    pub target_book_uid: String,
}

/// Result of moving provider links from one linked edition to the other
/// (ADR 0014 D9 amendment). The uids name the two sides; the providers list
/// is what changed owners.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLinkMoveOutcome {
    pub source_book_uid: String,
    pub target_book_uid: String,
    /// Providers whose link, cached status, and queued page turn moved.
    pub moved_providers: Vec<String>,
}
