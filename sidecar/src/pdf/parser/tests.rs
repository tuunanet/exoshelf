use super::tests_support::{build_pdf, write_pdf};
use super::*;
use crate::limits::ResourceLimits;
use std::fs;

/// A structurally valid PDF whose page tree holds `count` leaf pages
/// under one root (flat Kids array).
fn build_pdf_with_pages(count: usize) -> Vec<u8> {
    let kids: Vec<String> = (3..(count as u32) + 3)
        .map(|id| format!("{id} 0 R"))
        .collect();
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!(
            "<< /Type /Pages /Kids [{}] /Count {count} >>",
            kids.join(" ")
        ),
    ];
    for _ in 0..count {
        objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string());
    }
    tests_support::assemble_pdf(objects, "")
}

/// A structurally valid PDF whose page tree is a chain `depth` levels
/// deep ending in one page leaf: object 1 = catalog, objects 2..=depth+1
/// = chained Pages nodes, object depth+2 = the page leaf.
fn build_pdf_with_deep_tree(depth: usize) -> Vec<u8> {
    let mut objects = vec!["<< /Type /Catalog /Pages 2 0 R >>".to_string()];
    for node in 2..(depth as u32) + 2 {
        let next = if node == (depth as u32) + 1 {
            (depth as u32) + 2
        } else {
            node + 1
        };
        objects.push(format!("<< /Type /Pages /Kids [{next} 0 R] >>"));
    }
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string());
    tests_support::assemble_pdf(objects, "")
}

#[test]
fn parse_pdf_rejects_oversized_source_file() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("huge.pdf");
    std::fs::write(&path, vec![0u8; 200]).unwrap();
    let tight = ResourceLimits {
        max_source_file_bytes: 100,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_rejects_too_many_pages() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("many.pdf");
    std::fs::write(&path, build_pdf_with_pages(3)).unwrap();
    let tight = ResourceLimits {
        max_pages: 2,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_rejects_kids_array_over_node_budget() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("wide.pdf");
    // One Pages node whose Kids array alone holds 500 references (all to
    // one page): the node budget must trip at push time, before the walk
    // stacks the array, not only when the pops are counted one by one.
    let kids = "3 0 R ".repeat(500);
    let objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!("<< /Type /Pages /Kids [{kids}] /Count 500 >>"),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string(),
    ];
    std::fs::write(&path, tests_support::assemble_pdf(objects, "")).unwrap();
    let tight = ResourceLimits {
        max_page_tree_nodes: 100,
        max_pages: 50,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    match err {
        PdfError::Limit(err) => assert_eq!(err.limit, "max_page_tree_nodes"),
        other => panic!("expected limit error, got: {other:?}"),
    }
}

#[test]
fn parse_pdf_rejects_page_tree_over_node_budget() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("nodes.pdf");
    std::fs::write(&path, build_pdf_with_deep_tree(8)).unwrap();
    let tight = ResourceLimits {
        max_page_tree_nodes: 3,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_rejects_deep_page_tree() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("deep.pdf");
    std::fs::write(&path, build_pdf_with_deep_tree(8)).unwrap();
    let tight = ResourceLimits {
        max_page_tree_depth: 3,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_rejects_oversized_metadata_string() {
    let tmp = tempfile::tempdir().unwrap();
    let title: String = "t".repeat(4 << 10);
    let path = tmp.path().join("longtitle.pdf");
    std::fs::write(&path, tests_support::build_pdf(&[("Title", &title)])).unwrap();
    let tight = ResourceLimits {
        max_metadata_string_bytes: 100,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_rejects_expired_deadline() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("fixture.pdf");
    std::fs::write(&path, tests_support::build_pdf(&[("Title", "x")])).unwrap();
    let tight = ResourceLimits {
        max_parse_seconds: 0,
        ..ResourceLimits::DEFAULTS
    };
    let err = parse_pdf(&path, &tight).unwrap_err();
    assert!(matches!(err, PdfError::Limit(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_bytes_matches_parse_pdf() {
    let bytes = tests_support::build_pdf(&[("Title", "Reader Title")]);
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("equivalent.pdf");
    std::fs::write(&path, &bytes).unwrap();
    let via_path = parse_pdf(&path, &ResourceLimits::DEFAULTS).unwrap();
    let via_bytes = parse_pdf_bytes(&bytes, &ResourceLimits::DEFAULTS).unwrap();
    assert_eq!(via_path.metadata.title, "Reader Title");
    assert_eq!(via_bytes.metadata.title, "Reader Title");
}

#[test]
fn parse_pdf_bytes_rejects_garbage() {
    let err = parse_pdf_bytes(b"not a pdf", &ResourceLimits::DEFAULTS).unwrap_err();
    assert!(matches!(err, PdfError::Parse(_)), "got: {err:?}");
}

#[test]
fn parse_pdf_accepts_fixture_under_default_limits() {
    let fixture = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/books/minimal.pdf");
    parse_pdf(&fixture, &ResourceLimits::DEFAULTS).unwrap();
}

#[test]
fn extracts_title_author_and_subject() {
    let tmp = tempfile::tempdir().unwrap();
    let path = write_pdf(
        tmp.path(),
        "book.pdf",
        &build_pdf(&[
            ("Title", "The Quiet Meridian"),
            ("Author", "Elena Vasquez"),
            ("Subject", "tide charts and radio static"),
        ]),
    );

    let book = parse_pdf(&path, &crate::limits::ResourceLimits::DEFAULTS).unwrap();
    assert_eq!(book.metadata.title, "The Quiet Meridian");
    assert_eq!(book.metadata.author.as_deref(), Some("Elena Vasquez"));
    assert_eq!(
        book.metadata.description.as_deref(),
        Some("tide charts and radio static")
    );
}

#[test]
fn missing_info_dictionary_falls_back_to_file_name() {
    let tmp = tempfile::tempdir().unwrap();
    let path = write_pdf(tmp.path(), "Winter_Arithmetic.pdf", &build_pdf(&[]));

    let book = parse_pdf(&path, &crate::limits::ResourceLimits::DEFAULTS).unwrap();
    assert_eq!(book.metadata.title, "Winter Arithmetic");
    assert_eq!(book.metadata.author, None);
    assert_eq!(book.metadata.description, None);
}

#[test]
fn empty_title_field_falls_back_to_file_name() {
    let tmp = tempfile::tempdir().unwrap();
    let path = write_pdf(
        tmp.path(),
        "untitled.pdf",
        &build_pdf(&[("Title", ""), ("Author", "Someone")]),
    );

    let book = parse_pdf(&path, &crate::limits::ResourceLimits::DEFAULTS).unwrap();
    assert_eq!(book.metadata.title, "untitled");
    assert_eq!(book.metadata.author.as_deref(), Some("Someone"));
}

#[test]
fn utf16_strings_are_decoded() {
    let tmp = tempfile::tempdir().unwrap();
    let path = write_pdf_utf16(tmp.path(), "hex-title.pdf");

    let book = parse_pdf(&path, &crate::limits::ResourceLimits::DEFAULTS).unwrap();
    assert_eq!(book.metadata.title, "Hanah");
    assert_eq!(book.metadata.author.as_deref(), Some("H"));
}

/// Builds a PDF whose /Title uses a UTF-16BE hex string (`FEFF`-prefixed).
fn write_pdf_utf16(dir: &Path, name: &str) -> std::path::PathBuf {
    let objects: Vec<String> = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string(),
        "<< /Title <FEFF00480061006E00610068> /Author (H) >>".to_string(),
    ];

    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (index, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", index + 1));
    }
    let xref_offset = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
    pdf.push_str("0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
        objects.len() + 1
    ));
    let path = dir.join(name);
    fs::write(&path, pdf).unwrap();
    path
}

#[test]
fn garbage_bytes_report_a_parse_error() {
    let tmp = tempfile::tempdir().unwrap();
    let path = write_pdf(tmp.path(), "garbage.pdf", b"this is not a pdf at all");

    let err = parse_pdf(&path, &crate::limits::ResourceLimits::DEFAULTS).unwrap_err();
    assert!(matches!(err, PdfError::Parse(_)), "got: {err:?}");
}

#[test]
fn utf16_bom_decode_is_unit_testable() {
    // <FEFF 0048 0069> -> "Hi"
    assert_eq!(
        decode_pdf_string(&[0xFE, 0xFF, 0x00, 0x48, 0x00, 0x69]),
        "Hi"
    );
    // Plain literal bytes decode as PDFDocEncoding/Latin-1.
    assert_eq!(decode_pdf_string(b"Plain"), "Plain");
    assert_eq!(decode_pdf_string(b"  padded  "), "padded");
}
