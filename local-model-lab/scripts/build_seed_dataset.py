#!/usr/bin/env python
"""
Build a seed supervised fine-tuning/evaluation JSONL from local context.

This creates synthetic instruction examples from the existing non-confidential
export spreadsheets. It is not enough to train a high-quality model by itself,
but it gives the in-house model lab a concrete starting dataset format.
"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


LAB_ROOT = Path(__file__).resolve().parents[1]
PROJECT_ROOT = LAB_ROOT.parent
DATASETS_DIR = LAB_ROOT / "datasets"
SOURCE_DIR = PROJECT_ROOT / "P&ID data extraction"

SYSTEM_PROMPT = """You are an in-house P&ID extraction model for engineering review. Return only JSON. Never invent fields that are not visible or supported by context."""


def clean(value: str) -> str:
    return " ".join((value or "").split())


def shared_strings(zf: zipfile.ZipFile) -> list[str]:
    try:
        root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    except Exception:
        return []
    output = []
    for si in root:
        texts = [
            node.text
            for node in si.iter()
            if node.tag.endswith("}t") and node.text is not None
        ]
        output.append(clean(" ".join(texts)))
    return output


def read_xlsx_rows(path: Path) -> list[dict]:
    with zipfile.ZipFile(path) as zf:
        shared = shared_strings(zf)
        sheet_names = [
            name
            for name in sorted(zf.namelist())
            if name.startswith("xl/worksheets/") and name.endswith(".xml")
        ]
        all_rows: list[dict] = []
        for sheet in sheet_names:
            root = ET.fromstring(zf.read(sheet))
            rows: list[list[str]] = []
            for row in root.iter():
                if not row.tag.endswith("}row"):
                    continue
                cells: list[str] = []
                for cell in row:
                    if not cell.tag.endswith("}c"):
                        continue
                    cell_type = cell.attrib.get("t")
                    value = ""
                    for child in cell:
                        if child.tag.endswith("}v") and child.text is not None:
                            value = child.text
                            break
                        if child.tag.endswith("}is"):
                            value = " ".join(
                                n.text or ""
                                for n in child.iter()
                                if n.tag.endswith("}t")
                            )
                            break
                    if cell_type == "s" and value.isdigit():
                        index = int(value)
                        value = shared[index] if index < len(shared) else value
                    cells.append(clean(value))
                if any(cells):
                    rows.append(cells)
            if not rows:
                continue
            headers = rows[0]
            for values in rows[1:]:
                row = {
                    headers[index] if index < len(headers) and headers[index] else f"col_{index + 1}": value
                    for index, value in enumerate(values)
                    if value
                }
                if row:
                    all_rows.append(row)
    return all_rows


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-dir", type=Path, default=SOURCE_DIR)
    parser.add_argument("--output", type=Path, default=DATASETS_DIR / "seed_sft.jsonl")
    args = parser.parse_args()

    DATASETS_DIR.mkdir(parents=True, exist_ok=True)
    examples: list[dict] = []

    for xlsx_path in sorted(args.source_dir.glob("pid-extraction-export*.xlsx")):
        rows = read_xlsx_rows(xlsx_path)
        if not rows:
            continue
        answer = {
            "documentSummary": {
                "documentTitle": xlsx_path.stem,
                "drawingNumber": "",
                "pageNumber": 1,
                "overallConfidence": 0,
                "notes": "Seed target built from existing export spreadsheet."
            },
            "warnings": [
                "Seed row source is an existing spreadsheet, not a full visual re-annotation."
            ],
            "rows": rows,
        }
        examples.append(
            {
                "id": xlsx_path.stem,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": (
                            "Extract P&ID register rows for the supplied drawing. "
                            "Use the project schema and return JSON only. "
                            f"Source spreadsheet context: {xlsx_path.name}"
                        ),
                    },
                    {"role": "assistant", "content": json.dumps(answer, ensure_ascii=False)},
                ],
                "source_file": str(xlsx_path),
            }
        )

    with args.output.open("w", encoding="utf-8") as fh:
        for example in examples:
            fh.write(json.dumps(example, ensure_ascii=False) + "\n")

    print(f"Wrote {len(examples)} seed examples to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

