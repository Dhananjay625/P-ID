#!/usr/bin/env python
"""
Run an isolated local VLM extraction test.

Example:
  python scripts/local_vlm_infer.py --image page.png --model Qwen/Qwen2.5-VL-7B-Instruct

This does not call or modify the ExtractIQ prototype.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path


LAB_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PROMPT = LAB_ROOT / "datasets" / "openai_prompt_template.md"
DEFAULT_DOMAIN_CONTEXT = LAB_ROOT / "datasets" / "prompt_docx_context.md"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--model", default="Qwen/Qwen2.5-VL-7B-Instruct")
    parser.add_argument("--prompt", type=Path, default=DEFAULT_PROMPT)
    parser.add_argument("--domain-context", type=Path, default=DEFAULT_DOMAIN_CONTEXT)
    parser.add_argument("--no-domain-context", action="store_true")
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--max-new-tokens", type=int, default=2048)
    args = parser.parse_args()

    try:
        import torch
        from PIL import Image
        from transformers import AutoProcessor, Qwen2_5_VLForConditionalGeneration
    except Exception as exc:
        raise SystemExit(
            "Missing inference dependencies. Install requirements.txt on the target GPU machine first. "
            f"Original error: {exc}"
        )

    prompt = args.prompt.read_text(encoding="utf-8", errors="replace")
    prompt = prompt.replace("${documentName}", args.image.name)
    prompt = prompt.replace("${pageNumber}", "1")
    prompt = prompt.replace("${extractionMode}", "local-vlm")
    prompt = prompt.replace("${accuracyMode}", "local-test")
    prompt = prompt.replace("${imageMap}", "1. local-page-image (page): full-page bounds x=0, y=0, width=100, height=100")
    if not args.no_domain_context and args.domain_context.exists():
        domain_context = args.domain_context.read_text(encoding="utf-8", errors="replace").strip()
        if domain_context:
            prompt += (
                "\n\nAdditional project reference context from Prompt.docx:\n"
                f"{domain_context}\n"
                "\nUse this reference only to interpret visible evidence. Do not extract rows from the reference text itself.\n"
            )

    image = Image.open(args.image).convert("RGB")
    model = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        args.model,
        torch_dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        device_map="auto",
    )
    processor = AutoProcessor.from_pretrained(args.model)

    messages = [
        {
            "role": "user",
            "content": [
                {"type": "image", "image": image},
                {"type": "text", "text": prompt},
            ],
        }
    ]
    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[text], images=[image], padding=True, return_tensors="pt").to(model.device)

    started = time.time()
    generated_ids = model.generate(**inputs, max_new_tokens=args.max_new_tokens)
    elapsed = time.time() - started
    generated_ids = generated_ids[:, inputs.input_ids.shape[1]:]
    output_text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]

    payload = {
        "model": args.model,
        "image": str(args.image),
        "elapsed_seconds": elapsed,
        "output_text": output_text,
    }
    output = args.output or LAB_ROOT / "outputs" / f"{args.image.stem}.local_vlm.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
