#!/usr/bin/env python
"""
Collect local P&ID project context for the in-house model lab.

This script intentionally writes only inside local-model-lab/datasets.
It extracts:
- current OpenAI prompt template and schema source from extractiq/server/index.js;
- text from local DOCX, XLSX, PDF, MD, JS, TS, CSS, and TXT files;
- a manifest of the source files used.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import zipfile
from dataclasses import dataclass, asdict
from html import unescape
from pathlib import Path
from typing import Iterable
from xml.etree import ElementTree as ET

try:
    from pypdf import PdfReader
except Exception:  # pragma: no cover
    PdfReader = None


LAB_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PROJECT_ROOT = LAB_ROOT.parent
DATASETS_DIR = LAB_ROOT / "datasets"

TEXT_EXTENSIONS = {".md", ".txt", ".js", ".ts", ".tsx", ".css", ".json", ".html"}
DOCUMENT_EXTENSIONS = TEXT_EXTENSIONS | {".docx", ".xlsx", ".pdf"}
SKIP_PARTS = {"node_modules", "dist", "local-model-lab", ".git"}


@dataclass
class SourceRecord:
    path: str
    kind: str
    bytes: int
    text_chars: int
    status: str
    note: str = ""


def rel(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.as_posix()


def iter_source_files(project_root: Path) -> Iterable[Path]:
    for path in sorted(project_root.rglob("*")):
        if not path.is_file():
            continue
        if any(part in SKIP_PARTS for part in path.parts):
            continue
        if path.suffix.lower() in DOCUMENT_EXTENSIONS:
            yield path


def clean_xml_text(value: str) -> str:
    value = re.sub(r"\s+", " ", unescape(value or "")).strip()
    return value


def read_text_file(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def read_docx(path: Path) -> str:
    chunks: list[str] = []
    with zipfile.ZipFile(path) as zf:
        xml_names = [
            name
            for name in zf.namelist()
            if name.startswith("word/") and name.endswith(".xml")
        ]
        for name in xml_names:
            try:
                root = ET.fromstring(zf.read(name))
            except ET.ParseError:
                continue
            texts = []
            for node in root.iter():
                if node.tag.endswith("}t") and node.text:
                    texts.append(node.text)
            text = clean_xml_text(" ".join(texts))
            if text:
                chunks.append(f"[{name}]\n{text}")
    return "\n\n".join(chunks)


def xlsx_shared_strings(zf: zipfile.ZipFile) -> list[str]:
    try:
        root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    except Exception:
        return []
    strings = []
    for si in root:
        texts = []
        for node in si.iter():
            if node.tag.endswith("}t") and node.text:
                texts.append(node.text)
        strings.append(clean_xml_text(" ".join(texts)))
    return strings


def read_xlsx(path: Path) -> str:
    chunks: list[str] = []
    with zipfile.ZipFile(path) as zf:
        shared = xlsx_shared_strings(zf)
        sheets = sorted(
            name
            for name in zf.namelist()
            if name.startswith("xl/worksheets/") and name.endswith(".xml")
        )
        for sheet in sheets:
            try:
                root = ET.fromstring(zf.read(sheet))
            except ET.ParseError:
                continue
            rows: list[str] = []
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
                            texts = [
                                n.text
                                for n in child.iter()
                                if n.tag.endswith("}t") and n.text
                            ]
                            value = " ".join(texts)
                            break
                    if cell_type == "s" and value.isdigit():
                        idx = int(value)
                        value = shared[idx] if 0 <= idx < len(shared) else value
                    cells.append(clean_xml_text(value))
                if any(cells):
                    rows.append("\t".join(cells))
            if rows:
                chunks.append(f"[{sheet}]\n" + "\n".join(rows))
    return "\n\n".join(chunks)


def read_pdf(path: Path, max_pages: int | None = None) -> str:
    if PdfReader is None:
        return "[PDF text extraction skipped: pypdf is not installed]"
    reader = PdfReader(str(path))
    chunks: list[str] = []
    for index, page in enumerate(reader.pages):
        if max_pages is not None and index >= max_pages:
            break
        try:
            text = page.extract_text() or ""
        except Exception as exc:
            text = f"[page extraction failed: {exc}]"
        chunks.append(f"[page {index + 1}]\n{clean_xml_text(text)}")
    return "\n\n".join(chunks)


def read_supported_file(path: Path) -> tuple[str, str]:
    suffix = path.suffix.lower()
    if suffix in TEXT_EXTENSIONS:
        return read_text_file(path), suffix.lstrip(".")
    if suffix == ".docx":
        return read_docx(path), "docx"
    if suffix == ".xlsx":
        return read_xlsx(path), "xlsx"
    if suffix == ".pdf":
        return read_pdf(path), "pdf"
    raise ValueError(f"Unsupported file type: {path.suffix}")


def extract_balanced_source(source: str, marker: str) -> str:
    start = source.find(marker)
    if start < 0:
        return ""
    brace_start = source.find("{", start)
    if brace_start < 0:
        return ""
    depth = 0
    in_string: str | None = None
    escaped = False
    for index in range(brace_start, len(source)):
        char = source[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == in_string:
                in_string = None
            continue
        if char in ("'", '"', "`"):
            in_string = char
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                end = source.find(";", index)
                return source[start : end + 1 if end >= 0 else index + 1]
    return ""


def extract_prompt_template(source: str) -> str:
    marker = "function buildExtractionPrompt"
    start = source.find(marker)
    if start < 0:
        return ""
    return_pos = source.find("return `\nYou are extracting", start)
    if return_pos < 0:
        return ""
    template_start = return_pos + len("return `")
    template_end = source.find("\n`;", template_start)
    if template_end >= 0:
        return source[template_start:template_end].strip()
    return ""


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def write_jsonl(path: Path, rows: Iterable[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project-root", type=Path, default=DEFAULT_PROJECT_ROOT)
    parser.add_argument("--max-pdf-pages", type=int, default=None)
    parser.add_argument("--copy-raw", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args()

    project_root = args.project_root.resolve()
    DATASETS_DIR.mkdir(parents=True, exist_ok=True)

    documents: list[dict] = []
    manifest: list[SourceRecord] = []

    for path in iter_source_files(project_root):
        try:
            text, kind = read_supported_file(path)
            status = "ok"
            note = ""
        except Exception as exc:
            text = ""
            kind = path.suffix.lower().lstrip(".")
            status = "error"
            note = str(exc)
        stat = path.stat()
        record = SourceRecord(
            path=rel(path, project_root),
            kind=kind,
            bytes=stat.st_size,
            text_chars=len(text),
            status=status,
            note=note,
        )
        manifest.append(record)
        if text:
            documents.append(
                {
                    "source_path": record.path,
                    "kind": kind,
                    "text": text,
                }
            )
        if args.copy_raw:
            raw_target = DATASETS_DIR / "raw-source" / record.path
            raw_target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, raw_target)

    server_path = project_root / "extractiq" / "server" / "index.js"
    server_source = server_path.read_text(encoding="utf-8", errors="replace")
    prompt_template = extract_prompt_template(server_source)
    schema_source = extract_balanced_source(server_source, "const extractionSchema")

    prompt_path = DATASETS_DIR / "openai_prompt_template.md"
    prompt_docx_context_path = DATASETS_DIR / "prompt_docx_context.md"
    schema_path = DATASETS_DIR / "extraction_schema_source.js"
    prompt_path.write_text(prompt_template + "\n", encoding="utf-8")
    schema_path.write_text(schema_source + "\n", encoding="utf-8")

    prompt_docx_path = project_root / "P&ID data extraction" / "Prompt.docx"
    prompt_docx_context = ""
    if prompt_docx_path.exists():
        prompt_docx_context = read_docx(prompt_docx_path)
        prompt_docx_context_path.write_text(prompt_docx_context + "\n", encoding="utf-8")

    bundle = {
        "project_root": str(project_root),
        "current_openai_prompt_template": prompt_template,
        "current_extraction_schema_source": schema_source,
        "prompt_docx_context": prompt_docx_context,
        "documents": documents,
    }

    write_json(DATASETS_DIR / "context_bundle.json", bundle)
    write_json(DATASETS_DIR / "source_manifest.json", [asdict(item) for item in manifest])
    write_jsonl(
        DATASETS_DIR / "context_corpus.jsonl",
        (
            {
                "source_path": doc["source_path"],
                "kind": doc["kind"],
                "text": doc["text"],
            }
            for doc in documents
        ),
    )

    print(f"Collected {len(documents)} text sources")
    if args.copy_raw:
        print(f"Copied raw sources to {DATASETS_DIR / 'raw-source'}")
    print(f"Wrote {DATASETS_DIR / 'context_bundle.json'}")
    print(f"Wrote {prompt_path}")
    if prompt_docx_context:
        print(f"Wrote {prompt_docx_context_path}")
    print(f"Wrote {schema_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
