//! Overrides-only metadata writes for the "Update from Hardcover" action
//! (tuxbooks-qcax.5): persist picked fields and downloaded cover bytes without
//! rewriting the source file. The existing `services::metadata` module is over
//! the pre-push line cap, so the small override helpers are duplicated here;
//! the JSON-RPC tests pin the behaviour. Splitting that module and sharing the
//! rules is tracked in tuxbooks-yns6.

use sqlx::SqlitePool;

use crate::domain::{Book, BookMetadata, MetadataFields};
use crate::error::AppError;
use crate::repository::{books, metadata as repo};

/// Persist the comparison dialog's field picks as database overrides and
/// return the refreshed curation view. The minimal-override rules match the
/// private save-path `apply_form`: a value equal to the source clears its
/// override, an explicit empty clears a non-empty source, and the series name
/// and index move as one unit. The user's cover override is preserved and the
/// source EPUB/PDF is never touched.
pub async fn apply_form_overrides(
    pool: &SqlitePool,
    book_id: i64,
    form: &MetadataFields,
) -> Result<BookMetadata, AppError> {
    let book_uid = repo::book_uid_for_id(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let source_file_id = repo::primary_file_id(pool, &book_uid)
        .await?
        .ok_or(AppError::NotFound)?;
    let source = repo::load_source(pool, source_file_id).await?;
    let existing_overrides = repo::get_overrides(pool, &book_uid)
        .await?
        .unwrap_or_default();

    let title = repo::clean_required(&form.title, "title")?;
    let subtitle = clean_optional(&form.subtitle);
    let publisher = clean_optional(&form.publisher);
    let language = clean_optional(&form.language);
    let isbn = clean_optional(&form.isbn);
    let description = clean_optional(&form.description);
    let publication_date = clean_optional(&form.publication_date);
    let series_name = clean_optional(&form.series);
    let authors = clean_list(&form.authors);
    let subjects = clean_list(&form.subjects);
    let series_index = match form.series_index {
        Some(value) if value.is_finite() => Some(value),
        Some(_) => {
            return Err(AppError::InvalidInput(
                "series_index must be a finite number".into(),
            ))
        }
        None => None,
    };

    let series_unit = series_override(
        series_name.clone(),
        series_index,
        source.series.as_deref(),
        source.series_index,
    );

    let overrides = repo::OverrideRow {
        title: text_override(Some(title), Some(&source.title)),
        subtitle: text_override(subtitle, source.subtitle.as_deref()),
        publisher: text_override(publisher, source.publisher.as_deref()),
        language: text_override(language, source.language.as_deref()),
        isbn: text_override(isbn, source.isbn.as_deref()),
        description: text_override(description, source.description.as_deref()),
        publication_date: text_override(publication_date, source.publication_date.as_deref()),
        series: series_unit.clone(),
        series_index: if series_unit.is_some() {
            series_index
        } else {
            None
        },
        cover_path: existing_overrides.cover_path.clone(),
        authors_customized: authors != source.authors,
        subjects_customized: subjects != source.subjects,
    };

    crate::services::metadata::apply_synced_overrides(
        pool, book_id, &overrides, &authors, &subjects,
    )
    .await?;

    crate::services::metadata::get_book_metadata(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)
}

/// Replace a book's cover with image bytes downloaded by the adapter. The
/// declared media type is not trusted: the magic bytes decide whether the data
/// is a supported image. The bytes land in the content-addressed artwork cache,
/// only `cover_path` changes on the override row, and the source file is never
/// modified.
pub async fn set_cover_bytes(
    pool: &SqlitePool,
    book_id: i64,
    data: &[u8],
    covers_dir: &std::path::Path,
) -> Result<Book, AppError> {
    let book_uid = repo::book_uid_for_id(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let source_file_id = repo::primary_file_id(pool, &book_uid)
        .await?
        .ok_or(AppError::NotFound)?;

    let media_type = detect_image_media_type(data).ok_or_else(|| {
        AppError::InvalidInput("that file is not a PNG, JPEG, GIF, or WebP image".into())
    })?;
    let stored = crate::services::book_importer::write_cover_bytes(media_type, data, covers_dir)?
        .ok_or_else(|| AppError::InvalidInput("cover image was empty".into()))?;

    let mut overrides = repo::get_overrides(pool, &book_uid)
        .await?
        .unwrap_or_default();
    overrides.cover_path = Some(stored);
    repo::upsert_overrides(pool, &book_uid, &overrides).await?;
    repo::recompute_effective(pool, &book_uid, source_file_id).await?;

    books::get_book(pool, book_id)
        .await?
        .ok_or(AppError::NotFound)
}

/// Minimal-override rule for a form value against the source: equal clears the
/// override (inherit), differing stores it, empty on a non-empty source is an
/// explicit clear.
fn text_override(form: Option<String>, source: Option<&str>) -> Option<String> {
    let form = clean_optional(&form);
    match (form, source) {
        (None, None) => None,
        (None, Some("")) => None,
        (None, Some(_)) => Some(String::new()),
        (Some(value), Some(source_value)) if value == source_value => None,
        (Some(value), _) => Some(value),
    }
}

/// The series name and index form one override unit: whenever either differs
/// from the source the name is promoted, so the pair stays representable. An
/// overridden unit with no index means the user cleared the index; `Some("")`
/// clears the whole unit.
fn series_override(
    form_name: Option<String>,
    form_index: Option<f64>,
    source_name: Option<&str>,
    source_index: Option<f64>,
) -> Option<String> {
    let name = clean_optional(&form_name);
    let name_overridden = text_override(form_name, source_name);
    let index_overridden = form_index != source_index;
    match (name_overridden, index_overridden) {
        (None, false) => None,
        (Some(value), _) => Some(value),
        (None, true) => name.or_else(|| {
            source_name
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        }),
    }
}

fn clean_optional(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|trimmed| !trimmed.is_empty())
        .map(str::to_owned)
}

/// Trim, drop empties, and deduplicate a list while preserving order.
fn clean_list(values: &[String]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::with_capacity(values.len());
    for value in values {
        let trimmed = value.trim();
        if !trimmed.is_empty() && !cleaned.iter().any(|existing| existing == trimmed) {
            cleaned.push(trimmed.to_string());
        }
    }
    cleaned
}

/// Magic-byte sniffing: the adapter downloads bytes and any caller-declared
/// media type is untrusted.
fn detect_image_media_type(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if data.len() >= 12 && data.starts_with(b"RIFF") && &data[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffing_recognizes_the_supported_formats() {
        assert_eq!(
            detect_image_media_type(b"\x89PNG\r\n\x1a\n rest"),
            Some("image/png")
        );
        assert_eq!(
            detect_image_media_type(b"\xff\xd8\xff rest"),
            Some("image/jpeg")
        );
        assert_eq!(detect_image_media_type(b"GIF89a...."), Some("image/gif"));
        assert_eq!(detect_image_media_type(b"GIF87a...."), Some("image/gif"));
        assert_eq!(
            detect_image_media_type(b"RIFF\x00\x00\x00\x00WEBPVP8 "),
            Some("image/webp")
        );
        assert_eq!(detect_image_media_type(b"text"), None);
    }
}
