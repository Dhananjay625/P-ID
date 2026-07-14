# Model Candidates

This lab should evaluate model families that can run privately and are relevant to dense engineering document understanding.

## Primary Candidates

| Candidate | Role | Why evaluate | Laptop fit |
|---|---|---|---|
| Qwen3-VL 4B/8B Instruct | Main local VLM candidate | Strong current open vision-language family with small variants and image-to-text support. | Likely feasible with quantization; 8B may be tight depending on runtime and image size. |
| Qwen2.5-VL-7B Instruct | Fallback/stable VLM candidate | Known document/layout, structured-output, and visual-localization strengths. | Feasible target for quantized local experiments. |
| PaddleOCR-VL 1.5/1.6 | OCR/document parsing candidate | Compact document parsing model for text, layout, tables, and element recognition. | Good fit because it is small compared with general VLMs. |
| InternVL small variants | Secondary VLM comparison | Useful if Qwen fails on specific P&ID cases or runtime support is better. | Depends on exact variant and quantization. |

## Evaluation Priority

1. Start with Qwen3-VL 4B or 8B if tooling works cleanly.
2. Use Qwen2.5-VL-7B if Qwen3-VL local runtime support is unstable.
3. Add PaddleOCR-VL early because P&IDs depend heavily on small text and document layout.
4. Do not spend time on large 32B/72B-class models on the laptop; use rented/private high-VRAM GPU if needed.

## Model Selection Criteria

The winning local approach must be judged by P&ID performance, not generic benchmark scores.

Measure:

- tag and line-label extraction accuracy;
- source type and subtype classification;
- stream code and DN extraction;
- valid JSON/schema compliance;
- ability to cite visible evidence;
- approximate bounding-box usefulness;
- hallucinated rows;
- missed components;
- latency and VRAM use.

## Notes From Current Public Model Information

- Qwen3-VL has 4B/8B-class variants and is positioned as a stronger current Qwen vision-language generation.
- Qwen2.5-VL-7B documents support for visual localization and stable JSON-style coordinate outputs.
- PaddleOCR-VL 1.5 was released as a compact 0.9B document parsing model; PaddleOCR-VL 1.6 has also been published as a newer research direction.

Useful references:

- Qwen3-VL 8B model card: https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct
- Qwen2.5-VL 7B model card: https://huggingface.co/Qwen/Qwen2.5-VL-7B-Instruct
- PaddleOCR-VL docs: https://www.paddleocr.ai/v3.5.0/en/version3.x/pipeline_usage/PaddleOCR-VL.html
- PaddleOCR-VL 1.6 paper: https://arxiv.org/abs/2606.03264

