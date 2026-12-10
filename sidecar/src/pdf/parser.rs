use std::path::Path;

use lopdf::{Document, Object};

use super::PdfError;
use crate::limits::{Deadline, LimitExceeded, ResourceLimits};

/// lopdf load options for a hostile document: the limits table's stream
/// inflation cap (`max_stream_decompressed_bytes`) becomes lopdf's
/// `max_decompressed_size`, so a cross-reference or object stream that
/// inflates past the cap fails the load with a typed limit error instead of
/// an unbounded allocation (R-2).
pub(crate) fn load_options(limits: &ResourceLimits) -> lopdf::LoadOptions {
    lopdf::LoadOptions {
        max_decompressed_size: Some(
            usize::try_from(limits.max_stream_decompressed_bytes).unwrap_or(usize::MAX),
        ),
        ..lopdf::LoadOptions::default()
    }
}

/// Map a lopdf load failure to the typed error: the decompression cap trip
/// is a limit error (the quota is ours), everything else stays a parse
/// error.
pub(crate) fn load_error(err: lopdf::Error) -> PdfError {
    match err {
        lopdf::Error::Decompress(lopdf::DecompressError::MemoryLimitExceeded { limit }) => {
            PdfError::Limit(LimitExceeded {
                limit: "max_stream_decompressed_bytes",
                detail: format!("a document stream inflates past the {limit} byte load cap"),
            })
        }
        other => PdfError::Parse(other.to_string()),
    }
}

/// Bibliographic metadata extracted from a PDF's document information
/// dictionary. PDFs carry no publisher/ISBN/language fields reliably, so
/// those stay unset and the UI shows its placeholders.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PdfMetadata {
    /// `/Title`, falling back to a cleaned-up file name when absent.
    pub title: String,
    pub author: Option<String>,
    /// `/Subject` — PDFs have no dedicated description field.
    pub description: Option<String>,
}

/// Runtime- and database-independent representation of a parsed PDF.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PdfBook {
    pub metadata: PdfMetadata,
}

/// Open a PDF and extract its metadata. Missing or empty fields fall back to
/// the file name for the title; structural failures (not a PDF, broken xref,
/// unsupported encryption) are typed errors. Every stage enforces the
/// `limits` quotas (issue #83) and fails fast with a typed limit error.
pub fn parse_pdf(path: &Path, limits: &ResourceLimits) -> Result<PdfBook, PdfError> {
    limits.check_source_file(std::fs::metadata(path)?.len())?;
    let mut book = parse_pdf_bytes(&std::fs::read(path)?, limits)?;
    if book.metadata.title.is_empty() {
        book.metadata.title = fallback_title(path);
    }
    Ok(book)
}

/// Bytes-based parse core: same behavior as [`parse_pdf`] for an in-memory
/// source, without the file-name title fallback (an fd has no name; the
/// client reapplies it after decoding). The core returns the parsed title
/// even when empty.
pub fn parse_pdf_bytes(bytes: &[u8], limits: &ResourceLimits) -> Result<PdfBook, PdfError> {
    limits.check_source_file(bytes.len() as u64)?;
    let deadline = Deadline::start(limits);
    deadline.check()?;
    let doc = Document::load_mem_with_options(bytes, load_options(limits)).map_err(load_error)?;
    deadline.check()?;
    count_pages_bounded(&doc, limits)?;
    deadline.check()?;

    let info = info_dict(&doc);

    let read = |key: &[u8]| -> Result<Option<String>, PdfError> {
        let value = info
            .as_ref()
            .and_then(|dict| dict.get(key).ok())
            .and_then(|obj| resolve(&doc, obj))
            .and_then(|obj| obj.as_str().ok())
            .map(decode_pdf_string)
            .filter(|value| !value.is_empty());
        match value {
            Some(value) => {
                limits.check_metadata_string(&value)?;
                Ok(Some(value))
            }
            None => Ok(None),
        }
    };

    Ok(PdfBook {
        metadata: PdfMetadata {
            title: read(b"Title")?.unwrap_or_default(),
            author: read(b"Author")?,
            description: read(b"Subject")?,
        },
    })
}

/// Walk the page tree with explicit budgets (R-2): node visits and depth are
/// capped, the leaf count must fit `max_pages`, and the walk stops early once
/// the page budget is exceeded. The walk is iterative, so no PDF structure
/// can drive recursion.
fn count_pages_bounded(doc: &Document, limits: &ResourceLimits) -> Result<usize, PdfError> {
    let catalog = doc
        .trailer
        .get(b"Root")
        .ok()
        .and_then(|obj| resolve(doc, obj))
        .and_then(|obj| obj.as_dict().ok())
        .ok_or_else(|| PdfError::Parse("missing document catalog".into()))?;
    let Some(root) = catalog
        .get(b"Pages")
        .ok()
        .and_then(|obj| resolve(doc, obj))
        .and_then(|obj| obj.as_dict().ok())
    else {
        return Ok(0);
    };

    let mut visited = 0usize;
    let mut pages = 0usize;
    let mut stack: Vec<(&lopdf::Dictionary, usize)> = vec![(root, 1)];
    while let Some((dict, depth)) = stack.pop() {
        visited += 1;
        limits.check_page_tree_node(visited)?;
        limits.check_page_tree_depth(depth)?;
        match dict.get(b"Type").ok().and_then(|obj| obj.as_name().ok()) {
            Some(b"Page") => {
                pages += 1;
                limits.check_pages(pages)?;
            }
            _ => {
                if let Ok(kids) = dict.get(b"Kids").and_then(|obj| obj.as_array()) {
                    for kid in kids {
                        if let Some(kid_dict) = resolve(doc, kid).and_then(|obj| obj.as_dict().ok())
                        {
                            stack.push((kid_dict, depth + 1));
                        }
                    }
                }
                // Visited plus pending is everything the walk can still do:
                // checking it here keeps a wide Kids array from stacking
                // entries past the node budget before any pop is counted.
                limits.check_page_tree_node(visited + stack.len())?;
            }
        }
    }
    Ok(pages)
}

/// The bounded page count of a PDF on disk: the same load options, deadline,
/// and page-tree budgets a full parse enforces (R-2), without producing
/// metadata. Used for the section's "Your file: N pages" row
/// (tuxbooks-qcax.3); a file the parser rejects is a typed error the caller
/// turns into "no count".
pub fn count_pdf_pages(path: &Path, limits: &ResourceLimits) -> Result<usize, PdfError> {
    limits.check_source_file(std::fs::metadata(path)?.len())?;
    let bytes = std::fs::read(path)?;
    count_pdf_pages_bytes(&bytes, limits)
}

/// The bounded page count for an in-memory PDF source, with the same load
/// options, deadline, and page-tree budgets as [`count_pdf_pages`]. The
/// document worker uses this over its fd bytes so page counting obeys the
/// same worker-only parse boundary (W-1).
pub fn count_pdf_pages_bytes(bytes: &[u8], limits: &ResourceLimits) -> Result<usize, PdfError> {
    limits.check_source_file(bytes.len() as u64)?;
    let deadline = Deadline::start(limits);
    deadline.check()?;
    let doc = Document::load_mem_with_options(bytes, load_options(limits)).map_err(load_error)?;
    deadline.check()?;
    let pages = count_pages_bounded(&doc, limits)?;
    deadline.check()?;
    Ok(pages)
}

/// Follow one indirect-reference hop; lopdf stores trailer values as
/// `Reference` whenever the Info dictionary lives in an object stream.
fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Object> {
    match obj {
        Object::Reference(id) => doc.get_object(*id).ok(),
        _ => Some(obj),
    }
}

/// The Info dictionary from a document's trailer, following one indirect hop.
fn info_dict(doc: &Document) -> Option<lopdf::Dictionary> {
    doc.trailer
        .get(b"Info")
        .ok()
        .and_then(|obj| resolve(doc, obj))
        .and_then(|obj| obj.as_dict().ok().cloned())
}

/// PDF strings are either UTF-16BE (marked with a `FE FF` byte-order mark)
/// or PDFDocEncoding, which matches Latin-1 for the characters that matter
/// in bibliographic metadata. Decoding is best-effort, never lossy-panicking.
fn decode_pdf_string(bytes: &[u8]) -> String {
    let value = if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks(2)
            .filter(|pair| pair.len() == 2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        bytes.iter().map(|&byte| byte as char).collect()
    };
    value.trim().to_string()
}

/// Titles are mandatory in the library schema; a PDF without one is indexed
/// under a humanized file name rather than being rejected.
pub(crate) fn fallback_title(path: &Path) -> String {
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let humanized = stem.replace('_', " ").trim().to_string();
    if humanized.is_empty() {
        "Untitled PDF".to_string()
    } else {
        humanized
    }
}

#[cfg(test)]
mod tests;

/// Shared helpers for tests in other modules that need a real PDF on disk.
#[cfg(test)]
pub(crate) mod tests_support;
