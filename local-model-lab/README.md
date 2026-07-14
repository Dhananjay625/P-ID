# Local Model Lab

This folder is a fully isolated research sandbox for exploring an in-house model path for P&ID extraction.

It must not affect the current ExtractIQ prototype. Do not import code from this folder into the prototype, do not add prototype routes for it, and do not change the current OpenAI workflow until local results have been heavily benchmarked and reviewed.

## Goal

Explore whether a private/local model stack can eventually match or beat the current OpenAI-assisted P&ID extraction workflow for non-confidential engineering drawings.

The first goal is not to replace OpenAI. The first goal is to produce evidence:

- which local models can run on the laptop;
- how well they read dense P&ID text, symbols, tags, and line labels;
- whether they can produce reliable structured JSON;
- how much human correction is still required;
- what hardware would be needed for serious production use.

## Current Machine Baseline

- Laptop: Lenovo 82WQ
- CPU: Intel Core i9-13900HX, 24 cores / 32 logical processors
- RAM: 32 GB
- GPU: NVIDIA GeForce RTX 4080 Laptop GPU
- VRAM: 12 GB
- Storage: two approximately 1 TB NVMe SSDs

This is a strong development laptop and can run small quantized vision-language model experiments. It is not suitable for training a foundation model from scratch, running large 32B/72B-class VLMs comfortably, or production-scale fine-tuning.

## Folder Layout

```text
local-model-lab/
|-- README.md
|-- config/
|-- docs/
|   |-- feasibility.md
|   |-- model-candidates.md
|   `-- benchmark-plan.md
|-- datasets/
|   `-- raw-source/
|-- models/
|-- outputs/
|-- runs/
`-- scripts/
```

## Isolation Rules

- Keep all model downloads, generated outputs, logs, benchmark files, and notes inside this folder.
- Use only non-confidential sample P&IDs unless an approved private-data workflow exists.
- Do not modify `../extractiq/` as part of lab work.
- Do not wire local models into the app until a separate integration plan is approved.
- Treat every local model output as draft evidence that needs human review.

## First Milestone

The first milestone is a repeatable local experiment that:

1. renders or supplies a non-confidential P&ID page image;
2. runs a local VLM/OCR candidate;
3. asks for the same style of extraction rows used by the prototype;
4. saves raw output under `outputs/`;
5. scores the output using the benchmark plan in `docs/benchmark-plan.md`.

## What Is Built Here

This folder now contains a standalone replacement-model lab:

- `scripts/collect_project_context.py` gathers the project context, including the exact OpenAI extraction prompt and schema source from the current prototype.
- `datasets/prompt_docx_context.md` is extracted from `P&ID data extraction/Prompt.docx` and appended as domain context for local VLM tests.
- `scripts/build_seed_dataset.py` converts existing local Excel exports into seed supervised examples.
- `scripts/render_pdf_pages.py` renders non-confidential P&ID PDFs into PNG pages for VLM testing.
- `scripts/local_vlm_infer.py` runs one local VLM extraction test from a rendered image.
- `scripts/local_model_api.py` exposes a separate lab-only `/extract` API that can eventually mimic the OpenAI extraction role.
- `scripts/train_lora.py` starts LoRA fine-tuning from the seed dataset on a heavier GPU machine.

None of these scripts are imported by the current prototype.

## Setup On A GPU Machine

Create an environment from this folder:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

For CUDA machines, install the correct PyTorch build for the GPU first if the default package does not match the driver.

## Build The Local Context Dataset

```powershell
python scripts\collect_project_context.py
python scripts\build_seed_dataset.py
```

Expected outputs:

```text
datasets/context_bundle.json
datasets/context_corpus.jsonl
datasets/source_manifest.json
datasets/openai_prompt_template.md
datasets/prompt_docx_context.md
datasets/extraction_schema_source.js
datasets/seed_sft.jsonl
datasets/raw-source/
```

## Render A P&ID Page

```powershell
python scripts\render_pdf_pages.py --pdf "..\P&ID data extraction\DOC-01067_PID.pdf" --dpi 220 --max-pages 1
```

Rendered pages are written under `datasets/rendered-pages/`.

## Run A Local VLM Test

```powershell
python scripts\local_vlm_infer.py --image "datasets\rendered-pages\DOC-01067_PID_page_001.png" --model Qwen/Qwen2.5-VL-7B-Instruct
```

Raw model output is written under `outputs/`.

## Run The Lab-Only Replacement API

```powershell
uvicorn scripts.local_model_api:app --host 127.0.0.1 --port 8088
```

This API is intentionally separate from ExtractIQ. It is a future replacement candidate, not a current integration.

## Start LoRA Fine-Tuning

```powershell
python scripts\train_lora.py --model Qwen/Qwen2.5-7B-Instruct --dataset datasets\seed_sft.jsonl --max-steps 100
```

The current seed data is only a starting point. Serious fine-tuning needs more human-reviewed drawing examples with page images, expected rows, and evidence regions.
