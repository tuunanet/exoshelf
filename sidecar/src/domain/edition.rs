use serde::Serialize;

/// One durable book linked to another as a different edition of the same
/// work (ADR 0014 D9). The two books keep separate identities, files,
/// progress rows, and annotations; this is a user-confirmed relation, not a
/// merge.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow, Serialize)]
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
