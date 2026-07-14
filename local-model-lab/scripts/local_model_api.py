#!/usr/bin/env python
"""
Lab-only local model API.

This is a separate replacement-model service candidate. It is not imported by
ExtractIQ and does not modify the current prototype.
"""

from __future__ import annotations

import base64
import json
import time
from io import BytesIO
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field


LAB_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PROMPT = LAB_ROOT / "datasets" / "openai_prompt_template.md"
DEFAULT_DOMAIN_CONTEXT = LAB_ROOT / "datasets" / "prompt_docx_context.md"

app = FastAPI(title="P&ID Local Model Lab API", version="0.1.0")

MODEL_ID = "Qwen/Qwen2.5-VL-7B-Instruct"
_state: dict[str, Any] = {
    "model": None,
    "processor": None,
    "torch": None,
}


class ImageInput(BaseModel):
    dataUrl: str = Field(..., description="data:image/...;base64,...")
    label: str = "local-page-image"
    kind: str = "page"
    bounds: dict[str, float] | None = None


class ExtractRequest(BaseModel):
    documentName: str = "Uploaded P&ID"
    pageNumber: int = 1
    extractionMode: str = "local-vlm"
    accuracyMode: str = "local-test"
    images: list[ImageInput]
    model: str = MODEL_ID


def load_model(model_id: str) -> None:
    if _state["model"] is not None and _state.get("model_id") == model_id:
        return
    try:
        import torch
        from transformers import AutoProcessor, Qwen2_5_VLForConditionalGeneration
    except Exception as exc:
        raise RuntimeError(
            "Missing local model dependencies. Install requirements.txt on the GPU machine first."
        ) from exc

    _state["torch"] = torch
    _state["processor"] = AutoProcessor.from_pretrained(model_id)
    _state["model"] = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        model_id,
        torch_dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        device_map="auto",
    )
    _state["model_id"] = model_id


def decode_data_url(data_url: str):
    try:
        from PIL import Image
        encoded = data_url.split(",", 1)[1] if "," in data_url else data_url
        return Image.open(BytesIO(base64.b64decode(encoded))).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image dataUrl: {exc}") from exc


def build_prompt(req: ExtractRequest) -> str:
    template = DEFAULT_PROMPT.read_text(encoding="utf-8", errors="replace")
    image_map = []
    for index, image in enumerate(req.images):
        bounds = image.bounds or {"x": 0, "y": 0, "width": 100, "height": 100}
        image_map.append(
            f"{index + 1}. {image.label} ({image.kind}): full-page bounds "
            f"x={bounds.get('x', 0)}, y={bounds.get('y', 0)}, "
            f"width={bounds.get('width', 100)}, height={bounds.get('height', 100)}"
        )
    return (
        template
        .replace("${documentName}", req.documentName)
        .replace("${pageNumber}", str(req.pageNumber))
        .replace("${extractionMode}", req.extractionMode)
        .replace("${accuracyMode}", req.accuracyMode)
        .replace("${imageMap}", "\n".join(image_map))
    )


def append_domain_context(prompt: str) -> str:
    if not DEFAULT_DOMAIN_CONTEXT.exists():
        return prompt
    context = DEFAULT_DOMAIN_CONTEXT.read_text(encoding="utf-8", errors="replace").strip()
    if not context:
        return prompt
    return (
        prompt
        + "\n\nAdditional project reference context from Prompt.docx:\n"
        + context
        + "\n\nUse this reference only to interpret visible evidence. Do not extract rows from the reference text itself.\n"
    )


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "mode": "local-model-lab",
        "loaded": _state["model"] is not None,
        "model": _state.get("model_id", MODEL_ID),
    }


@app.post("/extract")
def extract(req: ExtractRequest) -> dict[str, Any]:
    if not req.images:
        raise HTTPException(status_code=400, detail="At least one image is required.")

    try:
        load_model(req.model)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    processor = _state["processor"]
    model = _state["model"]
    images = [decode_data_url(image.dataUrl) for image in req.images[:4]]
    prompt = append_domain_context(build_prompt(req))

    messages = [
        {
            "role": "user",
            "content": [
                *({"type": "image", "image": image} for image in images),
                {"type": "text", "text": prompt},
            ],
        }
    ]
    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[text], images=images, padding=True, return_tensors="pt").to(model.device)

    started = time.time()
    generated_ids = model.generate(**inputs, max_new_tokens=2048)
    elapsed = time.time() - started
    generated_ids = generated_ids[:, inputs.input_ids.shape[1]:]
    output_text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]

    try:
        parsed = json.loads(output_text)
    except json.JSONDecodeError:
        parsed = None

    return {
        "mode": "local-model-lab",
        "model": req.model,
        "elapsed_seconds": elapsed,
        "output_text": output_text,
        "parsed_json": parsed,
    }
