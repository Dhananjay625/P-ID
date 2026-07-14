# Benchmark Plan

The benchmark decides whether local/in-house models are good enough to continue toward eventual prototype integration.

## Data Rule

Use only non-confidential sample drawings. Do not use confidential client P&IDs unless a private-data workflow has been approved.

Recommended first inputs:

- copied sample PDF pages from the existing non-confidential project examples;
- rendered page images;
- zoomed crops or tiles from dense regions;
- human-reviewed expected rows.

## Benchmark Inputs

For each test page, store:

- source document name;
- page number;
- rendered image path;
- optional tile/crop paths;
- expected extraction rows;
- notes about dense or difficult regions.

## Expected Output Shape

Local model outputs should aim for the same conceptual row fields used by the prototype export and review workflow:

- plant;
- process;
- P&ID;
- document title;
- reference equipment;
- source type;
- progressive number;
- source subtype;
- tag;
- DN;
- insulation;
- accessibility;
- stream phase;
- stream code;
- confidence or uncertainty note;
- evidence text;
- approximate bounding box when possible.

Exact prototype integration is out of scope for this lab. The output shape is only used so results can be compared later.

## Metrics

Track these metrics per page and per model:

- schema validity: percentage of outputs that parse as valid JSON;
- row recall: percentage of expected sources found;
- row precision: percentage of returned rows that are real visible sources;
- tag accuracy: exact or acceptable tag/line-label match rate;
- field accuracy: correctness of source type, subtype, DN, phase, stream code, and equipment;
- bounding-box usefulness: reviewer can quickly find the cited evidence;
- hallucination count: rows unsupported by visible evidence;
- missed component count: expected rows not returned;
- latency: seconds per page or tile set;
- resource use: peak VRAM/RAM where measurable;
- reviewer effort: number of corrections needed before export-quality output.

## Pass/Fail Gates

A local model is not ready for app integration unless it meets all of these gates on a reviewed benchmark set:

- consistently valid JSON;
- no severe hallucination pattern;
- evidence text is useful to a reviewer;
- row recall and precision are close enough to the OpenAI baseline to justify further work;
- reviewer correction time is meaningfully reduced compared with manual extraction.

## Run Record Template

Each run should create a short note under `runs/` with:

```text
run_id:
date:
model:
runtime:
input_documents:
settings:
latency:
peak_vram:
schema_validity:
row_recall:
row_precision:
main_failures:
next_action:
```

## First Heavy-Test Sequence

1. Select 2-3 non-confidential P&ID pages.
2. Create human-reviewed expected rows.
3. Run OCR/document parsing alone.
4. Run VLM on full-page images.
5. Run VLM on tiled/cropped images.
6. Compare all outputs against expected rows.
7. Decide whether to continue with prompting, hybrid OCR+VLM, or a different model.

