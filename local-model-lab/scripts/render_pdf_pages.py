#!/usr/bin/env python
"""
Render non-confidential P&ID PDF pages into images for local VLM experiments.

This stays inside local-model-lab and does not use the ExtractIQ prototype.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


LAB_ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=LAB_ROOT / "datasets" / "rendered-pages")
    parser.add_argument("--dpi", type=int, default=220)
    parser.add_argument("--max-pages", type=int, default=None)
    args = parser.parse_args()

    try:
        import fitz
    except Exception as exc:
        raise SystemExit(
            "Missing PyMuPDF. Install requirements.txt first. "
            f"Original error: {exc}"
        )

    args.output_dir.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(str(args.pdf))
    zoom = args.dpi / 72
    matrix = fitz.Matrix(zoom, zoom)
    written = []

    for index, page in enumerate(doc):
        if args.max_pages is not None and index >= args.max_pages:
            break
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        output = args.output_dir / f"{args.pdf.stem}_page_{index + 1:03d}.png"
        pix.save(str(output))
        written.append(output)

    for path in written:
        print(path)
    print(f"Rendered {len(written)} page(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

