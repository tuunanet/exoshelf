use std::collections::HashMap;

use sqlx::{FromRow, SqlitePool};

use crate::domain::{
    HardcoverRebuildCachedEntry, HardcoverRebuildMatch, HardcoverRebuildRecord, ProviderLink,
    ProviderPendingProgress,
};
use crate::error::AppError;

#[derive(FromRow)]
struct EvidenceRow {
    book_uid: String,
    book_id: i64,
    title: String,
    progress_percent: Option<f64>,
    progress_updated_at: Option<String>,
    matched: bool,
    edition_id: Option<i64>,
    facts: Option<String>,
    match_updated_at: Option<String>,
}

#[derive(FromRow)]
struct CachedRow {
    book_uid: String,
    account_id: i64,
    user_book: Option<String>,
    updated_at: Option<String>,
}

#[derive(FromRow)]
struct EditionRow {
    book_uid_a: String,
    book_uid_b: String,
}

pub async fn list_evidence(pool: &SqlitePool) -> Result<Vec<HardcoverRebuildRecord>, AppError> {
    let rows = sqlx::query_as::<_, EvidenceRow>(
        "SELECT br.uid AS book_uid, br.id AS book_id, br.title, \
                rp.progress_percent, rp.updated_at AS progress_updated_at, \
                (m.book_uid IS NOT NULL) AS matched, \
                m.edition_id, m.facts, m.updated_at AS match_updated_at \
         FROM book_records br \
         LEFT JOIN reading_progress rp ON rp.book_uid = br.uid \
         LEFT JOIN provider_match_cache m \
           ON m.book_uid = br.uid AND m.provider = 'hardcover' \
         WHERE EXISTS (\
             SELECT 1 FROM book_provider_links l \
             WHERE l.book_uid = br.uid AND l.provider = 'hardcover'\
         ) OR m.book_uid IS NOT NULL \
         ORDER BY br.id",
    )
    .fetch_all(pool)
    .await?;
    let links = super::providers::list_all_links(pool).await?;
    let cached = sqlx::query_as::<_, CachedRow>(
        "SELECT book_uid, account_id, user_book, updated_at \
         FROM provider_user_book_cache WHERE provider = 'hardcover' \
         ORDER BY book_uid, account_id",
    )
    .fetch_all(pool)
    .await?;
    let pending = sqlx::query_as::<_, ProviderPendingProgress>(
        "SELECT book_uid, provider, progress_percent, queued_at \
         FROM book_provider_pending_progress WHERE provider = 'hardcover'",
    )
    .fetch_all(pool)
    .await?;
    let editions =
        sqlx::query_as::<_, EditionRow>("SELECT book_uid_a, book_uid_b FROM book_edition_links")
            .fetch_all(pool)
            .await?;

    let mut links_by_book: HashMap<String, ProviderLink> = links
        .into_iter()
        .filter(|link| link.provider == "hardcover")
        .map(|link| (link.book_uid.clone(), link))
        .collect();
    let mut cached_by_book: HashMap<String, Vec<HardcoverRebuildCachedEntry>> = HashMap::new();
    for row in cached {
        cached_by_book
            .entry(row.book_uid)
            .or_default()
            .push(HardcoverRebuildCachedEntry {
                account_id: row.account_id,
                user_book: row.user_book,
                updated_at: row.updated_at,
            });
    }
    let pending_by_book: HashMap<String, ProviderPendingProgress> = pending
        .into_iter()
        .map(|progress| (progress.book_uid.clone(), progress))
        .collect();
    let mut edition_links: HashMap<String, Vec<String>> = HashMap::new();
    for row in editions {
        edition_links
            .entry(row.book_uid_a.clone())
            .or_default()
            .push(row.book_uid_b.clone());
        edition_links
            .entry(row.book_uid_b.clone())
            .or_default()
            .push(row.book_uid_a);
    }
    for linked in edition_links.values_mut() {
        linked.sort();
        linked.dedup();
    }

    Ok(rows
        .into_iter()
        .map(|row| HardcoverRebuildRecord {
            link: links_by_book.remove(&row.book_uid),
            cached_entries: cached_by_book.remove(&row.book_uid).unwrap_or_default(),
            pending_progress: pending_by_book.get(&row.book_uid).cloned(),
            edition_link_book_uids: edition_links.remove(&row.book_uid).unwrap_or_default(),
            matched: row.matched.then_some(HardcoverRebuildMatch {
                edition_id: row.edition_id,
                facts: row.facts,
                updated_at: row.match_updated_at,
            }),
            book_uid: row.book_uid,
            book_id: row.book_id,
            title: row.title,
            progress_percent: row.progress_percent,
            progress_updated_at: row.progress_updated_at,
        })
        .collect())
}
