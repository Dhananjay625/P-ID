import argparse
import base64
import json
import re
import sys
import tempfile
import zipfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree


MAX_CONTEXT_CHARS = 14000
DEFAULT_MODEL = "Qwen/Qwen3-VL-4B-Instruct"


def main():
    parser = argparse.ArgumentParser(description="Run P&ID extraction with Qwen3-VL directly on this laptop.")
    parser.add_argument("--input", required=True, help="Path to a P&ID PDF or image.")
    parser.add_argument("--page", type=int, default=1, help="1-based page number for PDFs.")
    parser.add_argument("--context-dir", default="context", help="Folder containing project context docs.")
    parser.add_argument("--output", default="output/local_qwen.json", help="JSON output path.")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Hugging Face model id or local downloaded model folder.")
    parser.add_argument("--mode", choices=["full-page", "high-precision"], default="full-page", help="Use full-page on laptops first; high-precision sends 9 extra tiles.")
    parser.add_argument("--max-new-tokens", type=int, default=4096)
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
    content = run_qwen_local(args.model, prompt, images, args.max_new_tokens, args.temperature)
    parsed = parse_json(content)
    output_path.write_text(json.dumps(parsed, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote extraction JSON to {output_path}")


def run_qwen_local(model_name_or_path, prompt, images, max_new_tokens, temperature):
    import torch
    from qwen_vl_utils import process_vision_info
    from transformers import AutoProcessor

    try:
        from transformers import AutoModelForImageTextToText
        model_class = AutoModelForImageTextToText
    except ImportError:
        from transformers import AutoModelForMultimodalLM
        model_class = AutoModelForMultimodalLM

    dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
    model = model_class.from_pretrained(
        model_name_or_path,
        torch_dtype=dtype,
        device_map="auto",
        trust_remote_code=True,
    )
    processor = AutoProcessor.from_pretrained(model_name_or_path, trust_remote_code=True)

    with tempfile.TemporaryDirectory() as temp_dir:
        temp_paths = []
        for index, image in enumerate(images):
            png_path = Path(temp_dir) / f"extractiq-image-{index + 1}.png"
            data_url_to_bytes(image["dataUrl"], png_path)
            temp_paths.append(png_path)

        messages = [
            {
                "role": "user",
                "content": [
                    *[{"type": "image", "image": str(path)} for path in temp_paths],
                    {"type": "text", "text": prompt},
                ],
            }
        ]

        text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        image_inputs, video_inputs = process_vision_info(messages)
        inputs = processor(
            text=[text],
            images=image_inputs,
            videos=video_inputs,
            padding=True,
            return_tensors="pt",
        )
        inputs = inputs.to(model.device)

        generation_kwargs = {
            "max_new_tokens": max_new_tokens,
            "do_sample": temperature > 0,
        }
        if temperature > 0:
            generation_kwargs["temperature"] = temperature

        generated_ids = model.generate(**inputs, **generation_kwargs)
        trimmed = [
            output_ids[len(input_ids):]
            for input_ids, output_ids in zip(inputs.input_ids, generated_ids)
        ]
        return processor.batch_decode(trimmed, skip_special_tokens=True, clean_up_tokenization_spaces=False)[0]


def data_url_to_bytes(data_url, output_path):
    encoded = data_url.split(",", 1)[1]
    output_path.write_bytes(base64.b64decode(encoded))


def render_input(path: Path, page_number: int):
    import fitz
    from PIL import Image

    if path.suffix.lower() == ".pdf":
        doc = fitz.open(path)
        if page_number < 1 or page_number > len(doc):
            raise ValueError(f"Page {page_number} is outside PDF page range 1-{len(doc)}")
        page = doc[page_number - 1]
        scale = min(2.4, max(1.4, 1500 / page.rect.width))
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        return Image.open(BytesIO(pix.tobytes("png"))).convert("RGB")

    image = Image.open(path).convert("RGB")
    if image.width > 1600:
        ratio = 1600 / image.width
        image = image.resize((1600, max(1, int(image.height * ratio))), Image.Resampling.LANCZOS)
    return image


def create_tiles(image):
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
            chunks.append(f"## {path.name}\n{text[:4000]}")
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
- When using a tile, convert tile-local evidence position back into full-page normalized coordinates.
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

