"""Generate a PDF whose embedded /Title is one unbreakable token.

Slide-deck exports (Google Slides, PowerPoint) set the document /Title to the
deck name and leave /Author empty, so the library shows that token verbatim
with "Unknown author". The filename fallback would humanize underscores, which
is exactly why the fixture must carry the title in metadata instead.

Used by e2e/specs/library-grid.e2e.ts (tuxbooks-on71).

Usage: make-card-overflow-pdf.py <output.pdf> [title]
"""
import sys

PAGE_W, PAGE_H = 960, 540
DEFAULT_TITLE = "twistformer_261126_Mieskolainen"
FILL = "0.549 0.215 0.098"  # brick red, like a slide background


def pdf_text(value):
    """PDF document string: literal for ASCII, UTF-16BE + BOM otherwise."""
    if all(ord(ch) < 128 for ch in value):
        escaped = value.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        return f"({escaped})"
    return "<FEFF" + value.encode("utf-16-be").hex().upper() + ">"


def write_pdf(path, title):
    content = f"{FILL} rg 0 0 {PAGE_W} {PAGE_H} re f\n".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
        f"/Contents 4 0 R /Resources << >> >>".encode(),
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"endstream",
        f"<< /Title {pdf_text(title)} >>".encode(),  # no /Author on purpose
    ]
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for number, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R /Info 5 0 R >>\n"
        f"startxref\n{xref}\n%%EOF\n"
    ).encode()
    with open(path, "wb") as fh:
        fh.write(out)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    title = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_TITLE
    write_pdf(sys.argv[1], title)


if __name__ == "__main__":
    main()
