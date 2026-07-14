# In-House Model Feasibility

## Executive View

An in-house model path is feasible as a staged private inference and benchmarking project. It is not feasible to train a frontier LLM or VLM from scratch on the current laptop or as a near-term prototype task.

The practical path is:

1. start with open-weight vision-language and OCR/document models;
2. benchmark them against non-confidential P&ID samples;
3. improve extraction with rendering, tiling, OCR, prompting, and validation;
4. fine-tune only after enough reviewed correction data exists;
5. integrate with the prototype only after heavy testing proves quality.

## What "In-House" Means Here

In-house should mean privately controlled model execution and evaluation, not building a foundation model from zero.

Acceptable near-term forms:

- local inference on open-weight VLMs;
- private GPU workstation or private cloud inference;
- internally curated prompts, schemas, benchmark sets, and correction data;
- fine-tuning or adaptation after the workflow produces enough labelled examples.

Not realistic near-term:

- training a large multimodal foundation model from scratch;
- expecting a laptop-run 4B/8B model to match a frontier hosted model immediately;
- using local model output without reviewer QA.

## Laptop Feasibility

The RTX 4080 Laptop GPU with 12 GB VRAM is enough for small quantized VLM experiments. It should be treated as a development and feasibility machine.

Likely suitable:

- 4B/8B-class VLM experiments with quantization;
- compact OCR/document parsing models;
- prompt and schema experiments;
- small benchmark runs on selected pages.

Likely unsuitable:

- full-precision 32B/72B VLM inference;
- multi-page batch production inference;
- large fine-tuning jobs;
- training a P&ID-specific multimodal model from scratch.

## Expected Quality

A small local VLM will probably have weaker recall than OpenAI on dense P&ID drawings, especially for tiny tags, line labels, symbol classification, and bounding boxes.

The best chance is a hybrid pipeline:

- high-resolution PDF rendering;
- page tiling and zoomed crops;
- OCR/document parsing for text and layout;
- VLM reasoning over selected page regions;
- schema validation and human review.

## Decision Gate

The local model path should not affect the working prototype until it can repeatedly produce:

- valid extraction JSON;
- useful evidence locations;
- acceptable tag and line-label accuracy;
- low hallucination rates;
- measurable reviewer time savings.

