import argparse
import base64
import json
import re
import sys
import zipfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree

MODEL_DEFAULT = "qwen3-vl-32b"
API_BASE_DEFAULT = "http://127.0.0.1:8000/v1"
MAX_CONTEXT_CHARS = 18000


def main():
    parser = argparse.ArgumentParser(description="Standalone Qwen VL P&ID extraction lab.")
    parser.add_argument("--input", required=True, help="Path to a P&ID PDF or image.")
    parser.add_argument("--page", type=int, default=1, help="1-based page number for PDFs.")
    parser.add_argument("--context-dir", default="context", help="Folder containing project context docs.")
    parser.add_argument("--output", default="output/extraction.json", help="JSON output path.")
    parser.add_argument("--api-base", default=API_BASE_DEFAULT, help="OpenAI-compatible vLLM base URL.")
    parser.add_argument("--api-key", default="EMPTY", help="API key configured on the vLLM server.")
    parser.add_argument("--model", default=MODEL_DEFAULT, help="Served model name.")
    parser.add_argument("--mode", choices=["full-page", "high-precision"], default="high-precision")
    parser.add_argument("--temperature", type=float, default=0.0)
    args = parser.parse_args()

    input_path = Path(args.input)
    context_dir = Path(args.context_dir)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    page_image = render_input(input_path, args.page)
    images = [make_image_payload(f"Full page {args.page}", page_image, "page", {"x": 0, "y": 0, "width": 100, "height": 100})]
    if args.mode == "high-precision":
      images.extend(create_tiles(page_image))

    context_text = collect_context(context_dir)
    prompt = build_prompt(input_path.name, args.page, args.mode, context_text, images)

    from openai import OpenAI
    client = OpenAI(base_url=args.api_base, api_key=args.api_key)
    response = client.chat.completions.create(
        model=args.model,
        temperature=args.temperature,
        messages=[
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    *[
                        {
                            "type": "image_url",
                            "image_url": {"url": image["dataUrl"]},
                        }
                        for image in images
                    ],
                ],
            }
        ],
    )

    content = response.choices[0].message.content or ""
    parsed = parse_json(content)
    output_path.write_text(json.dumps(parsed, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote extraction JSON to {output_path}")


def render_input(path: Path, page_number: int):
    import fitz
    from PIL import Image

    if path.suffix.lower() == ".pdf":
        doc = fitz.open(path)
        if page_number < 1 or page_number > len(doc):
            raise ValueError(f"Page {page_number} is outside PDF page range 1-{len(doc)}")
        page = doc[page_number - 1]
        base_rect = page.rect
        scale = min(3.0, max(1.5, 1700 / base_rect.width))
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        return Image.open(BytesIO(pix.tobytes("png"))).convert("RGB")

    image = Image.open(path).convert("RGB")
    if image.width > 1900:
        ratio = 1900 / image.width
        image = image.resize((1900, max(1, int(image.height * ratio))), Image.Resampling.LANCZOS)
    return image


def create_tiles(image: Image.Image):
    grid = 3
    tile_width = image.width // grid
    tile_height = image.height // grid
    labels = [
        "top-left", "top-center", "top-right",
        "middle-left", "middle-center", "middle-right",
        "bottom-left", "bottom-center", "bottom-right",
    ]
    payloads = []
    for index, label in enumerate(labels):
        col = index % grid
        row = index // grid
        sx = col * tile_width
        sy = row * tile_height
        sw = image.width - sx if col == grid - 1 else tile_width
        sh = image.height - sy if row == grid - 1 else tile_height
        tile = image.crop((sx, sy, sx + sw, sy + sh))
        payloads.append(make_image_payload(label, tile, "tile", {
            "x": sx / image.width * 100,
            "y": sy / image.height * 100,
            "width": sw / image.width * 100,
            "height": sh / image.height * 100,
        }))
    return payloads


def make_image_payload(label, image, kind, bounds):
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return {
        "label": label,
        "kind": kind,
        "bounds": bounds,
        "dataUrl": f"data:image/png;base64,{encoded}",
    }


def collect_context(context_dir: Path) -> str:
    if not context_dir.exists():
        return ""
    chunks = []
    for path in sorted(context_dir.glob("*")):
        if path.suffix.lower() == ".docx":
            text = read_docx(path)
        elif path.suffix.lower() == ".pdf":
            text = read_pdf_text(path)
        elif path.suffix.lower() in {".txt", ".md"}:
            text = path.read_text(encoding="utf-8", errors="ignore")
        else:
            continue
        text = re.sub(r"\s+", " ", text).strip()
        if text:
            chunks.append(f"## {path.name}\n{text[:5000]}")
    return "\n\n".join(chunks)[:MAX_CONTEXT_CHARS]


def read_pdf_text(path: Path) -> str:
    import fitz

    doc = fitz.open(path)
    return "\n".join(page.get_text("text") for page in doc)


def read_docx(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        xml = archive.read("word/document.xml")
    root = ElementTree.fromstring(xml)
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    return "\n".join(node.text or "" for node in root.findall(".//w:t", namespace))


def build_prompt(document_name, page_number, mode, context_text, images):
    image_map = "\n".join(
        f"{index + 1}. {image['label']} ({image['kind']}): "
        f"full-page bounds x={image['bounds']['x']:.2f}, y={image['bounds']['y']:.2f}, "
        f"width={image['bounds']['width']:.2f}, height={image['bounds']['height']:.2f}"
        for index, image in enumerate(images)
    )
    return f"""
You are extracting LDAR and P&ID register data from a non-confidential Process and Instrumentation Diagram.

Document: {document_name}
Page: {page_number}
Image mode: {mode}

Images supplied:
{image_map}

Project context:
{context_text or "No external context text was available."}

Use the full-page image for overall context and tile images as zoomed evidence windows. Tile bounds tell you where each crop sits on the full page. All returned boundingBox coordinates must be full-page normalized percentages from 0 to 100.

Extract LDAR/P&ID rows. Focus on valves, instruments, line labels, drain/vent labels, equipment connections, methane-bearing process/fuel gas services, and visible source symbols.

Rules:
- Return only rows supported by visible evidence.
- Do not invent tags, pipe sizes, stream codes, insulation, accessibility, or methane relevance.
- Prefer tight evidence-level bounding boxes.
- When using a tile, convert the tile-local evidence position back into full-page normalized coordinates.
- evidenceText must explain what is visible and where.
- uncertaintyReason must tell a reviewer what to verify next.

Return only valid JSON with this exact top-level shape:
{{
  "documentSummary": {{
    "documentTitle": "string",
    "drawingNumber": "string",
    "pageNumber": number,
    "overallConfidence": number,
    "notes": "string"
  }},
  "warnings": ["string"],
  "rows": [
    {{
      "plant": "string",
      "process": "string",
      "pid": "string",
      "documentTitle": "string",
      "referenceEquipment": "string",
      "sourceType": "string",
      "progressiveNumber": "string",
      "sourceSubtype": "string",
      "tag": "string",
      "dnMm": "string",
      "insulation": "string",
      "accessibility": "string",
      "streamPhase": "string",
      "streamCode": "string",
      "confidenceScore": number,
      "confidenceBand": "High|Medium|Low",
      "sourcePage": number,
      "evidenceText": "string",
      "drawingRegion": "string",
      "boundingBox": {{"x": number, "y": number, "width": number, "height": number}} or null,
      "methaneRelevance": "Likely methane|Possible methane|Unclear|Not methane indicated",
      "methaneReasoning": "string",
      "uncertaintyReason": "string"
    }}
  ]
}}
""".strip()


def parse_json(content: str):
    try:
        return json.loads(content)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", content, flags=re.S)
        if not match:
            print(content, file=sys.stderr)
            raise
        return json.loads(match.group(0))


if __name__ == "__main__":
    main()
