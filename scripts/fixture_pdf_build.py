"""Low-level PDF object building for the book fixtures: raster XObjects,
outline-tree planning, and the deterministic build_pdf writer shared by
every generated PDF fixture. Split out of make-fixture.py under the
500-line policy (tuxbooks-cf2); byte-identical output is load-bearing."""

import zlib


def image_xobject(image: dict) -> tuple[str, bytes]:
    """One Flate-compressed raster XObject: (object body, stream bytes)."""
    pixels = image["pixels"]
    compressed = zlib.compress(pixels, 9)
    colorspace = "/DeviceGray" if image.get("gray") else "/DeviceRGB"
    body = (
        f"<< /Type /XObject /Subtype /Image /Width {image['width']} "
        f"/Height {image['height']} /ColorSpace {colorspace} "
        f"/BitsPerComponent 8 /Filter /FlateDecode /Length {len(compressed)} >>"
    )
    return body, compressed


def collect_image_objects(
    pages: list[dict], first_object: int
) -> tuple[list[tuple[str, bytes]], dict[int, list[tuple[str, int]]], int]:
    """Allocate raster image XObjects page by page: returns the object
    bodies, each page's (name, object-number) refs, and the next free
    object number."""
    image_objects: list[tuple[str, bytes]] = []
    page_image_refs: dict[int, list[tuple[str, int]]] = {}
    next_object = first_object
    for page_index, page in enumerate(pages, start=1):
        refs = []
        for image in page.get("images", []):
            number = next_object
            next_object += 1
            body, stream = image_xobject(image)
            image_objects.append((body, stream))
            refs.append((image["name"], number))
        if refs:
            page_image_refs[page_index] = refs
    return image_objects, page_image_refs, next_object


def allocate_outline_tree(
    outline: list[dict] | None, first_object: int
) -> tuple[int | None, list[dict], int]:
    """Plan the outline tree before any object body is built: the catalog
    needs the /Outlines root's object number, and item numbers are allocated
    depth-first (pre-order). Returns (root number or None, top-level nodes,
    next free object number)."""
    if not outline:
        return None, [], first_object
    root = first_object
    next_number = root + 1

    def allocate(entry: dict, parent: int) -> dict:
        nonlocal next_number
        node = {
            "title": entry["title"],
            "page": entry["page"],
            "number": next_number,
            "parent": parent,
            "children": [],
        }
        next_number += 1
        node["children"] = [allocate(child, node["number"]) for child in entry.get("children", [])]
        return node

    top = [allocate(entry, root) for entry in outline]
    return root, top, next_number


def build_pdf(
    pages: list[dict],
    title: str,
    subject: str,
    outline: list[dict] | None = None,
) -> bytes:
    """Deterministic multi-page PDF: catalog, page tree, Info dictionary, one
    page object + one content stream per page, and a standard Helvetica font.
    Each entry of `pages` is {"mediabox": (x0, y0, w, h), "label": str}; every
    page draws a filled rectangle and two text lines ("ExoShelf PDF Fixture"
    and the label) so a rendered canvas is visibly non-blank on any page size.
    A page may instead carry {"stream": bytes} (a raw content stream) and
    {"images": [{"name", "width", "height", "gray" | "rgb", "pixels": bytes}]}
    — Flate-compressed XObjects for pages with raster content (the smart-
    colors fixture). `outline` is an optional list of {"title", "page",
    "children": [...]} entries (1-based page numbers) emitted as a classic
    /Outlines tree with explicit /XYZ destinations. Byte-identical on every
    run (no timestamps), so imported book ids stay stable."""

    def pdf_string(value: str) -> str:
        escaped = value.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")
        return f"({escaped})"

    def info_entry(key: str, value: str) -> str:
        return f"/{key} {pdf_string(value)}"

    def default_page_stream(label: str, height: float) -> bytes:
        content = "\n".join(
            [
                "0.20 0.47 0.79 rg",
                f"72 {height - 192:.0f} 216 144 re f",
                "0 0 0 rg",
                f"BT /F1 40 Tf 72 {height - 272:.0f} Td {pdf_string('ExoShelf PDF Fixture')} Tj ET",
                f"BT /F1 28 Tf 72 {height - 332:.0f} Td {pdf_string(label)} Tj ET",
            ]
        )
        return content.encode("ascii")

    page_count = len(pages)
    first_page, last_page = 4, 4 + page_count - 1
    first_stream, last_stream = last_page + 1, last_page + page_count
    font_object = last_stream + 1

    # Raster image XObjects (smart-colors fixture only): allocated right
    # after the font object so documents without images keep the exact
    # object numbering they always had.
    image_objects, page_image_refs, next_object = collect_image_objects(pages, font_object + 1)

    # The outline tree is planned before any object body is built: the
    # catalog needs the /Outlines root's object number, and item numbers are
    # allocated depth-first (pre-order) right after the last static object.
    outline_root, outline_top, next_object = allocate_outline_tree(outline, next_object)

    def subtree_count(node: dict) -> int:
        return 1 + sum(subtree_count(child) for child in node["children"])

    def outline_item_dict(node: dict, prev: int | None, nxt: int | None) -> str:
        parts = [
            f"/Title {pdf_string(node['title'])}",
            f"/Parent {node['parent']} 0 R",
        ]
        if prev is not None:
            parts.append(f"/Prev {prev} 0 R")
        if nxt is not None:
            parts.append(f"/Next {nxt} 0 R")
        if node["children"]:
            parts.append(f"/First {node['children'][0]['number']} 0 R")
            parts.append(f"/Last {node['children'][-1]['number']} 0 R")
            parts.append(f"/Count {sum(subtree_count(child) for child in node['children'])}")
        dest_page = first_page + node["page"] - 1
        parts.append(f"/Dest [{dest_page} 0 R /XYZ null null null]")
        return "<< " + " ".join(parts) + " >>"

    catalog = "<< /Type /Catalog /Pages 2 0 R"
    if outline_root is not None:
        catalog += f" /Outlines {outline_root} 0 R"
    catalog += " >>"

    objects: list[bytes | str] = [
        catalog,
        " ".join(
            [
                "<< /Type /Pages",
                f"/Kids [{' '.join(f'{page} 0 R' for page in range(first_page, last_page + 1))}]",
                f"/Count {page_count} >>",
            ]
        ),
        " ".join(
            [
                "<<",
                info_entry("Title", title),
                info_entry("Author", "Grace Hopper"),
                info_entry("Subject", subject),
                ">>",
            ]
        ),
    ]
    for index, page in enumerate(pages, start=1):
        _, _, width, height = page["mediabox"]
        xobject_entries = ""
        if index in page_image_refs:
            xobject_entries = " ".join(f"/{name} {number} 0 R" for name, number in page_image_refs[index])
            xobject_entries = f" /XObject << {xobject_entries} >>"
        objects.append(
            " ".join(
                [
                    "<< /Type /Page /Parent 2 0 R",
                    f"/MediaBox [{' '.join(str(coord) for coord in page['mediabox'])}]",
                    f"/Resources << /Font << /F1 {font_object} 0 R >>{xobject_entries} >>",
                    f"/Contents {first_stream + index - 1} 0 R >>",
                ]
            )
        )
    for index, page in enumerate(pages, start=1):
        stream = page["stream"] if "stream" in page else default_page_stream(page["label"], page["mediabox"][3])
        objects.append((f"<< /Length {len(stream)} >>", stream))
    objects.append(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    )
    for body, stream in image_objects:
        objects.append((body, stream))
    if outline_root is not None:
        objects.append(
            " ".join(
                [
                    "<< /Type /Outlines",
                    f"/First {outline_top[0]['number']} 0 R",
                    f"/Last {outline_top[-1]['number']} 0 R",
                    f"/Count {sum(subtree_count(node) for node in outline_top)} >>",
                ]
            )
        )
        # Emit item bodies in ascending object-number order (pre-order
        # allocation guarantees this walk is already sorted).
        def emit(nodes: list[dict]) -> None:
            for index, node in enumerate(nodes):
                prev = nodes[index - 1]["number"] if index > 0 else None
                nxt = nodes[index + 1]["number"] if index < len(nodes) - 1 else None
                objects.append(outline_item_dict(node, prev, nxt))
                emit(node["children"])

        emit(outline_top)

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, body in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf += f"{index} 0 obj\n".encode("ascii")
        if isinstance(body, tuple):
            stream_dict, stream = body
            pdf += f"{stream_dict}\nstream\n".encode("ascii")
            pdf += stream
            pdf += b"\nendstream\nendobj\n"
        else:
            pdf += f"{body}\nendobj\n".encode("ascii")

    xref_offset = len(pdf)
    pdf += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii")
    for offset in offsets:
        pdf += f"{offset:010} 00000 n \n".encode("ascii")
    pdf += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R /Info 3 0 R >>\n"
        f"startxref\n{xref_offset}\n%%EOF\n"
    ).encode("ascii")
    return bytes(pdf)


