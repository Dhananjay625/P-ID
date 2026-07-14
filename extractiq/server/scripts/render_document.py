import argparse
import json
import math
from pathlib import Path


def emit(payload, code=0):
    print(json.dumps(payload, separators=(",", ":")))
    raise SystemExit(code)


def main():
    parser = argparse.ArgumentParser(description="Render a document into page images and overlapping tiles.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--document-id", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--dpi", type=int, default=240)
    parser.add_argument("--tile-size", type=int, default=1400)
    parser.add_argument("--overlap", type=int, default=180)
    args = parser.parse_args()

    try:
        from PIL import Image
    except ImportError as exc:
        emit({"ok": False, "error": {"code": "PILLOW_MISSING", "message": "Install Pillow to render document images.", "detail": str(exc)}}, 2)

    input_path = Path(args.input)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    pages_dir = output_dir / "pages"
    tiles_dir = output_dir / "tiles"
    pages_dir.mkdir(parents=True, exist_ok=True)
    tiles_dir.mkdir(parents=True, exist_ok=True)

    suffix = input_path.suffix.lower()
    try:
        if suffix == ".pdf":
            pages = render_pdf(input_path, pages_dir, tiles_dir, args.document_id, args.dpi, args.tile_size, args.overlap, Image)
        else:
            pages = render_image(input_path, pages_dir, tiles_dir, args.document_id, args.dpi, args.tile_size, args.overlap, Image)
    except Exception as exc:
        emit({"ok": False, "error": {"code": "DOCUMENT_RENDER_FAILED", "message": "Could not render document.", "detail": str(exc)}}, 1)

    emit({"ok": True, "pages": pages})


def render_pdf(input_path, pages_dir, tiles_dir, document_id, dpi, tile_size, overlap, Image):
    try:
        import fitz
    except ImportError as exc:
        emit({"ok": False, "error": {"code": "PYMUPDF_MISSING", "message": "Install PyMuPDF to render PDFs.", "detail": str(exc)}}, 2)

    doc = fitz.open(input_path)
    rendered = []
    for index, page in enumerate(doc, start=1):
        matrix = fitz.Matrix(dpi / 72, dpi / 72)
        pixmap = page.get_pixmap(matrix=matrix, alpha=False)
        image_path = pages_dir / f"page-{index}.png"
        pixmap.save(image_path)
        image = Image.open(image_path)
        page_id = f"{document_id}-page-{index}"
        pdf_width = float(page.rect.width)
        pdf_height = float(page.rect.height)
        rendered.append({
            "id": page_id,
            "documentId": document_id,
            "pageNumber": index,
            "pdfWidth": pdf_width,
            "pdfHeight": pdf_height,
            "imageWidth": image.width,
            "imageHeight": image.height,
            "dpi": dpi,
            "renderScaleX": image.width / max(pdf_width, 1),
            "renderScaleY": image.height / max(pdf_height, 1),
            "rotation": int(page.rotation or 0),
            "imagePath": str(image_path.resolve()),
            "tiles": create_tiles(image, tiles_dir, document_id, page_id, index, tile_size, overlap)
        })
    doc.close()
    return rendered


def render_image(input_path, pages_dir, tiles_dir, document_id, dpi, tile_size, overlap, Image):
    image = Image.open(input_path).convert("RGB")
    image_path = pages_dir / "page-1.png"
    image.save(image_path)
    page_id = f"{document_id}-page-1"
    return [{
        "id": page_id,
        "documentId": document_id,
        "pageNumber": 1,
        "pdfWidth": image.width,
        "pdfHeight": image.height,
        "imageWidth": image.width,
        "imageHeight": image.height,
        "dpi": dpi,
        "renderScaleX": 1,
        "renderScaleY": 1,
        "rotation": 0,
        "imagePath": str(image_path.resolve()),
        "tiles": create_tiles(image, tiles_dir, document_id, page_id, 1, tile_size, overlap)
    }]


def create_tiles(image, tiles_dir, document_id, page_id, page_number, tile_size, overlap):
    step = max(1, tile_size - overlap)
    columns = max(1, math.ceil(max(1, image.width - overlap) / step))
    rows = max(1, math.ceil(max(1, image.height - overlap) / step))
    tiles = []
    for row in range(rows):
        for column in range(columns):
            x = min(column * step, max(0, image.width - 1))
            y = min(row * step, max(0, image.height - 1))
            right = min(image.width, x + tile_size)
            bottom = min(image.height, y + tile_size)
            if right - x <= 0 or bottom - y <= 0:
                continue
            tile_id = f"{page_id}-tile-{row + 1}-{column + 1}"
            tile_path = tiles_dir / f"page-{page_number}-tile-{row + 1}-{column + 1}.png"
            image.crop((x, y, right, bottom)).save(tile_path)
            tiles.append({
                "id": tile_id,
                "pageId": page_id,
                "documentId": document_id,
                "pageNumber": page_number,
                "tileX": int(x),
                "tileY": int(y),
                "tileWidth": int(right - x),
                "tileHeight": int(bottom - y),
                "overlap": int(overlap),
                "imagePath": str(tile_path.resolve())
            })
    return tiles


if __name__ == "__main__":
    main()
