# ExtractIQ — Model & Extraction Architecture

This document explains how ExtractIQ turns a P&ID (Piping & Instrumentation Diagram)
PDF/image into structured, reviewable register rows. There are **two separate
extraction architectures** living side by side in the codebase, and the app you
click through (the "Live extraction" / "Run extraction" UI) uses only the second
one. Both are documented here because both exist in code and are reachable via API.

---

## 1. Overview

```
                    ┌──────────────────────────────┐
                    │        Frontend (React)       │
                    │  src/main.tsx (single SPA)    │
                    └───────────────┬───────────────┘
                                    │ REST (fetch)
                    ┌───────────────▼───────────────┐
                    │   Express server (server/*)    │
                    │        server/index.js         │
                    └───────────────┬───────────────┘
                     ┌──────────────┴──────────────┐
                     │                              │
        ┌────────────▼────────────┐   ┌─────────────▼─────────────┐
        │  Path A — Full-page      │   │  Path B — OCR-first        │
        │  vision extraction       │   │  pipeline (ACTIVE / UI)     │
        │  POST /api/extract       │   │  POST /api/documents/:id/   │
        │                          │   │       process                │
        └──────────────────────────┘   └───────────────────────────┘
```

- **Path A** sends whole rendered page images straight to an OpenAI vision model
  and asks it to invent the full register in one shot. It's the older/simpler
  design, still wired up, and is what silently activates as a **demo fallback**
  when no `OPENAI_API_KEY` is set.
- **Path B** is the one the running app actually uses (the screen with
  "Document Canvas", tile overlays, "Show boxes", "Snapshot region",
  "Rescan snapshots"). It never sends page images to the LLM. Instead it is a
  classic **detect → classify → validate** computer-vision pipeline where the
  LLM is used only as a text-only *validator/classifier* over OCR output, not
  as a vision model.

The rest of this document focuses on **Path B**, since that's the architecture
behind every screenshot in current testing, and calls out Path A where relevant.

---

## 2. Path B — OCR-first pipeline (the live architecture)

Entry point: `server/lib/pipeline.js → processDocument()`, invoked from
`POST /api/documents/:id/process` in `server/index.js`.

```
PDF/image file
   │
   ▼
[1] Page rendering            server/scripts/render_document.py
   │  (pdfjs/Pillow → PNG pages @ 240 DPI, tiled into 1400×1400px
   │   tiles with 180px overlap)
   ▼
[2] OCR per tile               server/scripts/paddle_ocr.py  (PaddleOCR, ONNX)
   │  (per-tile text boxes + confidence, mapped back to full-page coords)
   ▼
[3] Symbol detection           server/scripts/detect_symbols.py (OpenCV)
   │  (Hough-circle instrument bubbles + other CV shape heuristics)
   ▼
[4] Candidate generation        server/lib/candidates.js
   │  (pure regex/heuristics — no model call)
   │  Builds 5 kinds of candidates from OCR + symbols:
   │    • single_ocr_box        – one OCR text box
   │    • grouped_ocr_line      – OCR fragments on the same line, gap-split
   │    • stacked_ocr_group     – OCR fragments stacked vertically/near each other
   │    • page_region           – notes block / title block regions
   │    • computer_vision_symbol – a detected shape + its nearest OCR text
   │  Classifies each into equipment/instrument/valve/line/tag/etc. via regex,
   │  scores and dedupes them (bbox-overlap + text similarity), caps at 220.
   ▼
[5] AI validation (LLM)        server/lib/openaiValidation.js
   │  (THIS is the only LLM call in Path B — text-only, no images)
   │  Model: OpenAI Responses API (gpt-5.4-mini / gpt-5.5) or NVIDIA NIM
   │  Given: candidate text + cleanedText + groupedText + nearbyText + bbox
   │  Asked to: classify category, confirm/clean tag, write evidenceText,
   │  score confidence 0-100, flag needsReview, give a rejectedReason.
   │  Explicitly instructed NOT to invent text absent from the candidate.
   │  Constrained by a strict JSON Schema (`validationSchema`).
   ▼
[6] Result validation           server/lib/validation.js
   │  (pure code, no model call — a second, independent gate)
   │  Rejects/flags: bad bbox geometry, blank/low-contrast crops,
   │  missing OCR evidence for the claimed text, invalid tag regex,
   │  confidence < 65 → needs_attention.
   ▼
[7] Duplicate merge             server/lib/duplicateMerge.js
   │  (pure code) Same page + same category + (same tag OR ≥88% text
   │  similarity) + bbox IoU ≥ 0.45 → merge, keep higher-confidence fields.
   ▼
[8] Row mapping / payload       server/lib/pipeline.js → mapReviewItemToLegacyRow()
      Converts each surviving item into the register row shape the UI renders
      (tag, category, confidence, evidenceText, bounding box, review status).
```

### Key architectural properties

- **No vision model in the loop.** The LLM in Path B never sees pixels. It only
  ever sees OCR strings, regex-derived candidate text, and neighboring-text
  context (`nearbyText`) as JSON. All "reading" of the drawing is done by
  PaddleOCR + OpenCV upstream; the LLM's job is narrow: classify/clean/score
  text that already exists.
- **Strict JSON Schema enforcement.** Both providers force `response_format`/
  `text.format` to a JSON Schema (`validationSchema` in `openaiValidation.js`),
  so the model cannot return free text — every result must match the
  `{id, documentId, pageNumber, sourceTileId, category, tag, description, bbox,
  evidenceText, confidence, reasoningShort, needsReview, rejectedReason}` shape.
- **Dual independent gates.** A result can be produced by the LLM but still get
  rejected by the deterministic `validation.js` checks (bbox geometry, blank
  crop, missing OCR evidence, tag regex) — the LLM's classification is never
  trusted blindly.
- **Two swappable providers, same contract:**
  | Provider | Endpoint | Call shape |
  |---|---|---|
  | OpenAI | `POST /v1/responses` | single batch (up to 160 candidates), `json_schema` strict mode |
  | NVIDIA NIM | `POST /v1/chat/completions` | batched in groups of 8 (max 32 candidates), `json_object` mode, retried singly on batch timeout |
- **Models currently configured** (`.env` → read in `server/index.js`):
  - `OPENAI_MODEL=gpt-5.4-mini` — the default/"Standard" tier shown in the UI dropdown
  - `OPENAI_HIGH_ACCURACY_MODEL=gpt-5.5` — the "high precision" tier; auto-falls back to the standard model if it errors
  - `NVIDIA_MODEL=nvidia/nemotron-3-ultra-550b-a55b` — alternate provider via NVIDIA NIM
- **Tiling:** pages are rendered at 240 DPI, then split into 1400×1400px tiles
  with 180px overlap (`render_document.py`) so OCR/CV can run per-tile at usable
  resolution on large drawings; coordinates are mapped back to full-page space
  before candidate generation.

### Known gap in this schema

The `validationSchema` used by Path B has **no `methaneRelevance` /
`methaneReasoning` fields at all** — the model is never asked to assess methane
relevance. Those fields only exist in Path A's schema (see below). Because of
that, `mapReviewItemToLegacyRow()` in `pipeline.js` hardcodes
`methaneRelevance: "Unclear"` / `methaneReasoning: ""` on every row, which is
why the Methane Assessment panel is empty for every extracted row in the live
app today.

---

## 3. Path A — Full-page vision extraction (legacy / demo fallback)

Entry point: `POST /api/extract` → `extractWithOpenAI()` in `server/index.js`.

```
Rendered page image(s)
   │
   ▼
Single OpenAI vision call (whole page image + prompt + optional context files:
   the Kimray P&ID reading guide PDF, project component/exclusion docs)
   │
   ▼
Model directly returns the entire register: plant, process, tag, source type,
DN, insulation, accessibility, stream phase/code, confidence, evidenceText,
boundingBox, methaneRelevance, methaneReasoning, uncertaintyReason, etc.
```

This path is a single model call that does *both* detection and classification
directly from pixels, with a much richer per-row schema (including methane
assessment) and support for an "audit pass" and prior "QA learning summary"
context. It is **not** what generates the tile-overlay UI seen in testing — it
powers the older whole-document JSON extraction — and it's also the path that
transparently substitutes `buildDemoExtraction()` canned rows when
`OPENAI_API_KEY` is unset, so a misconfigured key silently produces fake demo
data rather than an error.

---

## 4. Data flow summary

```
document upload → SQLite (server/lib/storage.js)
                     │
                     ├─ pages, tiles, ocr_results, candidates
                     ├─ ai_results (raw LLM responses, audit trail)
                     ├─ validated_extractions (post-validation/merge rows)
                     └─ processing_logs (per-stage log for the "why this row" panel)
```

Every stage in Path B writes to SQLite via `better-sqlite3` (`server/lib/
storage.js`), which is what powers the "Why this row was extracted" and
processing-log trail visible in the Review Inspector panel — it's a straight
readout of the `processing_logs` / `ai_results` tables, not a live re-query of
the model.

---

## 5. Tech stack summary

| Layer | Technology |
|---|---|
| Frontend | React 19 + Vite 7 + TypeScript, single SPA (`src/main.tsx`) |
| Backend | Node.js + Express 5 (`server/index.js`) |
| Database | SQLite via `better-sqlite3` |
| PDF/image rendering | Python (pdfjs/Pillow) via `server/scripts/render_document.py` |
| OCR | PaddleOCR (ONNX runtime), `server/scripts/paddle_ocr.py` |
| Symbol/shape detection | OpenCV (Python), `server/scripts/detect_symbols.py` |
| Candidate classification | Pure JS regex/heuristics, `server/lib/candidates.js` |
| LLM validation/classification (Path B) | OpenAI Responses API (`gpt-5.4-mini`/`gpt-5.5`) or NVIDIA NIM (`nemotron-3-ultra-550b-a55b`) |
| LLM full-page vision extraction (Path A) | OpenAI vision, same model config |
| Geometry/validation | Pure JS (`server/lib/coordinates.js`, `validation.js`) |
