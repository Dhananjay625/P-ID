# ExtractIQ

<p align="center">
  <img src="docs/assets/extractiq-logo-transparent.png" alt="ExtractIQ logo" width="560" />
</p>

<p align="center">
  <strong>Precision extraction for engineering documents.</strong>
</p>

<p align="center">
  <img alt="React" src="https://img.shields.io/badge/React-19-1f6feb?style=flat-square" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square" />
  <img alt="Vite" src="https://img.shields.io/badge/Vite-7-646cff?style=flat-square" />
  <img alt="Express" src="https://img.shields.io/badge/Express-5-22272e?style=flat-square" />
  <img alt="Prototype" src="https://img.shields.io/badge/status-working%20prototype-0f766e?style=flat-square" />
</p>

ExtractIQ is a local browser-based prototype for AI-assisted P&ID extraction and QA/QC review. It helps engineering reviewers turn non-confidential Process and Instrumentation Diagrams into structured LDAR/P&ID register data, while keeping a human reviewer in control of every exported row.

The product idea is simple: let AI do the slow first pass, then give the reviewer a precise, visual way to check every result against the drawing before anything leaves the system.

## Visual Overview

### Full Review Console

The main workspace combines document selection, PDF rendering, extraction controls, a review register, and an inspector panel in one engineering review console.

![ExtractIQ dashboard workspace](docs/assets/dashboard-workspace.png)

### Document Canvas

The PDF canvas renders the selected drawing in-browser, with page controls, extraction mode, zoom controls, box visibility, and render actions.

![ExtractIQ document canvas](docs/assets/document-canvas.png)

### Local Document Directory

The document rail now works like a local project directory: reviewers can browse folders, upload files into the selected folder, create or rename folders, remove files, and keep generated CSV/XLSX outputs alongside source P&IDs and context documents.

![ExtractIQ local document directory](docs/assets/document-directory.png)

### Extraction Box Highlights

ExtractIQ overlays AI-generated evidence boxes directly on the P&ID canvas so reviewers can compare extracted tags, instruments, valves, lines, and drawing regions against the source PDF.

![ExtractIQ extraction bounding boxes on a P&ID canvas](docs/assets/canvas-highlights.png)

### Review Register And Inspector

The lower workspace is built for review: extracted rows are editable, approval status is visible, and the inspector explains evidence, methane relevance, uncertainty, notes, and export fields.

![ExtractIQ review register](docs/assets/review-register.png)

### Expanded Review Mode

The document canvas can expand into a focused QA/QC view. The rest of the app is blurred behind it so the reviewer can concentrate on the drawing.

![ExtractIQ expanded review mode](docs/assets/expanded-review-mode.png)

### Zoom And Pan Review

The expanded canvas supports zooming, scrolling, and click-drag panning so reviewers can inspect dense P&ID regions more comfortably.

![ExtractIQ zoom and pan review](docs/assets/zoom-pan-review.png)

## What ExtractIQ Does

ExtractIQ lets a reviewer browse a local project-style document directory, select a P&ID, upload non-confidential drawings or supporting files, render drawings in-browser, run AI extraction, inspect evidence, edit extracted rows, approve or reject outputs, and export the final register to CSV or XLSX.

The application is designed for QA/QC review, not blind automation. AI outputs are treated as draft extractions. The reviewer remains responsible for checking visible evidence, confidence, location quality, methane relevance, and final export values.

## Core Workflow

```mermaid
flowchart LR
  A["Select or upload non-confidential P&ID"] --> B["Render drawing page"]
  B --> C["Run high-precision AI extraction"]
  C --> D["Review extracted register rows"]
  D --> E["Locate evidence on PDF canvas"]
  E --> F["Edit, approve, or reject rows"]
  F --> G["Export CSV/XLSX register"]
```

## Key Features

- Browse a local document directory with folders for context documents, source P&IDs, prompts, and generated outputs.
- Create, rename, remove, and drag files or folders inside the local document rail.
- Upload non-confidential PDF, image, spreadsheet, text, ZIP, or supporting files into the selected folder.
- Render PDF pages directly in the browser using PDF.js.
- Run high-precision AI extraction using a full-page image plus a 3x3 tile grid.
- Extract structured LDAR/P&ID register rows.
- Review confidence, visible evidence, location quality, methane relevance, and uncertainty notes.
- Click register rows to locate and highlight matching drawing evidence.
- Show or hide extraction bounding boxes on the PDF canvas.
- Scroll normally inside the canvas.
- Use `Ctrl + mouse wheel` to zoom the drawing.
- Pan the drawing with left-click drag when zoomed or scrollable.
- Expand the document canvas into a focused review overlay.
- Edit extracted rows before export.
- Approve or reject individual rows.
- Export approved rows to CSV or XLSX using the required 14-column output template.

## Setup

```bash
npm install
cp .env.example .env      # then fill in your own API keys
```

**Environment.** `.env` is gitignored and must never be committed. `.env.example` is the template and must only ever contain **empty** values for `OPENAI_API_KEY` / `NVIDIA_API_KEY`.

> On macOS/Linux, set `PYTHON=.venv-ocr/bin/python3` in your `.env` — the value in `.env.example` is a Windows path.

**Python OCR environment** (needed for extraction; the app runs without it, but OCR will not):

```bash
python3.12 -m venv .venv-ocr          # 3.12 specifically — paddlepaddle 2.6.2 has no 3.13 wheel
.venv-ocr/bin/pip install -r server/scripts/ocr-requirements.txt setuptools
```

**OCR models (`server/scripts/onnx-models/`) are not committed** — they're ~10MB of binaries and are excluded from git. `server/scripts/paddle_ocr.py` expects `det.onnx`, `rec.onnx`, and `cls.onnx` there; they are the standard PaddleOCR detection/recognition/classification models converted to ONNX (e.g. via `paddle2onnx`).

If those files are absent the code **falls back automatically** to stock PaddleOCR (`paddle_ocr.py:47`) — functional, but dramatically slower on Apple Silicon, where the ONNX path is what makes OCR usable at all. See `CHANGELOG.md` (2026-07-09) for the full story.

```bash
npm run dev               # Vite + Express
npm test                  # node --test tests/*.test.js
```

## Project status

Actively under development, and **not yet a hands-off extractor**. Current measured quality on the 8-document test set: **85% precision** (pooled over 30 runs, up from 55%). Recall is **not yet measurable** — there is no labelled ground truth.

Known open issues, each with evidence, severity, and proposed fixes, are tracked in **[`DEBUG_MAP.md`](DEBUG_MAP.md)**. Read that before relying on output. Notably: the register row count can still swing run-to-run on identical input, and the NVIDIA provider is currently non-functional.

## Architecture

```mermaid
flowchart TB
  subgraph Browser["React Browser App"]
    UI["Review console"]
    DIRECTORY["Local document directory"]
    PDF["PDF.js rendering"]
    TABLE["Editable extraction register"]
    EXPORT["CSV/XLSX export"]
  end

  subgraph Server["Local Express API"]
    FILES["Document library API"]
    EXTRACT["Extraction endpoint"]
    SCHEMA["Structured JSON schema"]
  end

  subgraph AI["AI Provider Layer"]
    OPENAI["OpenAI vision model"]
    FUTURE["Future local/open-source VLM"]
  end

  UI --> PDF
  UI --> DIRECTORY
  UI --> TABLE
  TABLE --> EXPORT
  DIRECTORY --> FILES
  UI --> EXTRACT
  EXTRACT --> SCHEMA
  EXTRACT --> OPENAI
  EXTRACT -. future .-> FUTURE
```

## Export Columns

ExtractIQ exports the same 14 fields expected by the current output template:

| # | Column |
|---:|---|
| 1 | Plant |
| 2 | Process |
| 3 | P&ID |
| 4 | Document title |
| 5 | Reference equipment |
| 6 | Source type |
| 7 | Progressive n&deg; |
| 8 | Source subtype |
| 9 | Tag |
| 10 | DN (mm) |
| 11 | Insulation |
| 12 | Indication of accessibility |
| 13 | Stream phase |
| 14 | Stream code |

Internal QA/QC fields such as confidence, evidence text, methane reasoning, validation status, reviewer notes, and bounding boxes stay inside the review workflow and are not added to the export template.

## Why This Exists

P&ID review can involve a lot of repetitive extraction work: reading line labels, equipment references, valves, instruments, stream codes, drain and vent references, accessibility notes, and title block information. Standard OCR can help with text, but it does not understand the engineering context well enough on its own.

ExtractIQ uses AI to make a first pass, then gives the reviewer tools to verify what was extracted directly against the drawing. The prototype is especially focused on workflows where traceability and reviewer confidence matter.

## Data And Privacy

This prototype is intended for **non-confidential example data only** when using third-party AI services.

Do not send confidential client drawings, proprietary plant documentation, or sensitive engineering data to public third-party APIs unless the organisation has approved a suitable private or enterprise data-processing arrangement.

The longer-term production path should support a vendor-agnostic AI layer and evaluation of private or local open-source vision-language models.

## Tech Stack

| Area | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Styling | Plain CSS, responsive dashboard layout |
| Backend | Express |
| PDF rendering | PDF.js |
| AI extraction | OpenAI vision model with structured output |
| Export | Browser-generated CSV/XLSX |
| Review workflow | Editable rows, evidence panel, validation status, bounding boxes |

## Project Structure

```text
extractiq/
|-- docs/
|   `-- assets/
|       |-- dashboard-workspace.png
|       |-- document-canvas.png
|       |-- document-directory.png
|       |-- canvas-highlights.png
|       |-- review-register.png
|       |-- expanded-review-mode.png
|       |-- zoom-pan-review.png
|       |-- extractiq-logo-transparent.png
|       `-- extractiq-mark.png
|-- public/
|   |-- ExtractIQ.png
|   |-- extractiq-logo-transparent.png
|   `-- extractiq-mark.png
|-- server/
|   `-- index.js
|-- src/
|   |-- main.tsx
|   `-- styles.css
|-- .env.example
|-- index.html
|-- package.json
`-- README.md
```

## Getting Started

Install dependencies:

```powershell
npm install
```

Create your local environment file:

```powershell
Copy-Item .env.example .env
```

Add your OpenAI API key to `.env`:

```env
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.4-mini
OPENAI_HIGH_ACCURACY_MODEL=gpt-5.5
PORT=5174
```

Start the local app:

```powershell
npm run dev
```

Open the frontend:

```text
http://127.0.0.1:5173
```

The backend API runs on:

```text
http://127.0.0.1:5174
```

If `OPENAI_API_KEY` is missing, ExtractIQ runs in clearly labelled demo fallback mode.

## Notes For GitHub

Before pushing this project, keep secrets and generated dependencies out of Git:

```gitignore
.env
node_modules/
dist/
*.log
*.tsbuildinfo
```

The repository should include `.env.example`, but never commit your real `.env` file.

## Prototype Status

ExtractIQ is currently a working local prototype. It demonstrates the core review workflow, but extraction results should still be treated as AI-assisted draft outputs that require human verification before use.
