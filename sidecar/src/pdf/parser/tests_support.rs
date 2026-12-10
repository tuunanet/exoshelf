//! Shared helpers for tests in other modules that need a real PDF on disk.
use std::fs;
use std::path::Path;

/// Assembles object bodies into a structurally valid PDF with a correct
/// xref table. `trailer_extra` is spliced into the trailer dictionary
/// (e.g. `/Info 4 0 R`).
pub(crate) fn assemble_pdf(objects: Vec<String>, trailer_extra: &str) -> Vec<u8> {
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
        "trailer\n<< /Size {} /Root 1 0 R {trailer_extra} >>\nstartxref\n{xref_offset}\n%%EOF\n",
        objects.len() + 1
    ));
    pdf.into_bytes()
}

/// Assembles a minimal but structurally valid PDF: catalog, pages, one
/// page, and an Info dictionary built from the given entries. Offsets
/// are computed so the xref table is correct.
pub(crate) fn build_pdf(info_entries: &[(&str, &str)]) -> Vec<u8> {
    let mut objects: Vec<String> = Vec::new();
    objects.push("<< /Type /Catalog /Pages 2 0 R >>".to_string());
    objects.push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string());
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string());
    let info_dict = info_entries
        .iter()
        .map(|(key, value)| format!("/{key} ({value})"))
        .collect::<Vec<_>>()
        .join(" ");
    let info_ref = if info_dict.is_empty() {
        String::new()
    } else {
        format!("/Info {} 0 R", objects.len() + 1)
    };
    if !info_dict.is_empty() {
        objects.push(format!("<< {info_dict} >>"));
    }

    assemble_pdf(objects, &info_ref)
}

pub(crate) fn write_pdf(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}
