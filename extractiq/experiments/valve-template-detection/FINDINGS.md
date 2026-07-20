# Valve symbol detection — ISARC-2022 method read + a testable proxy on our page

**Date:** 2026-07-17 · **Document:** DOC-EXAMPLE (`doc-1784027324373-w7og0evs`), page 1 · **Status:**
experiment only, NOT integrated. Nothing in the pipeline touched.

Paper: **Gupta, Wei, Czerniawski, "Automated Valve Detection in P&ID Diagrams," ISARC 2022 (ASU).**
Full text: `../multiscale-detection/_isarc2022_valve_paper.pdf` (IAARC open proceedings, paper 52).

## What the paper actually does (architecture + numbers, from the full PDF)

- **Model:** YOLO **v2** with a **ResNet-50** backbone as feature extractor + a CNN detection head.
  **Single class** ("Target Symbol" = one valve). Input **256×256**; full-sheet inference by
  **sliding window 256×256, stride 256**.
- **Synthetic-data recipe (the paper's real contribution):** 3 industry sheets (2 for training-data
  generation, **1 held out for test**), original res 10100×6600. Store the target valve as **8
  orientation exemplars**. Random-crop 256×256 backgrounds, **paste an exemplar at a random location,
  auto-record `[x,y,w,h]`** → free labels, no human annotation. If a crop already contained a real
  target (≈1 in 70), add that box manually.
  - **Phase-1:** 1000 crops, target-only.
  - **Phase-2:** (a) downscale sheets to 3800×2450 *before* cropping so each crop carries more
    background/context; (b) also paste one of **14 look-alike symbols** as adversarial negatives.
    1500 crops.
- **Results (small):** test sheet has **5** target instances.
  - **Phase-1: 3/5 correct, 2 false positives (on look-alikes), 2 missed** → P≈R≈0.60.
  - **Phase-2: 5/5, zero errors.**
  - The entire gain came from **more background context + adversarial look-alike negatives**.
- **Stated limits:** one symbol only; single-contractor style; **N=5** test — "encouraging proof of
  concept," not a validated detector.

## Why we could not run the paper's own method here

No `torch` / `ultralytics` in either venv, CPU-only arm64. Training a YOLOv2 (or a modern equivalent)
needs that stack and a synthetic dataset build. So instead we tested the paper's **detection target**
— "localize this one valve symbol" — with the cheapest appearance detector that needs no training:
**multi-scale template matching (NCC)**. Template matching has *no learned discrimination*, so it is
effectively the paper's **Phase-1 without even the learning** — the right probe for one question:
**is the valve symbol localizable by appearance at all on our marked-up sheet**, where the tuned
Hough circle detector scored **0/16 valves at IoU ≥ 0.2** (see `../multiscale-detection/`).

## The test (`detect_valve_template.py`)

Target = **globe valve** (circle-with-X), whose look-alike is the plain instrument **balloon**
(circle) — the same visually-similar/functionally-different setup the paper used. One template cropped
from `r2_globe_valve_50` (44×44 px), matched at scales 0.80–1.30, `TM_CCOEFF_NORMED`, peak-picked,
NMS. Scored inside the two fully-annotated regions so false positives are classifiable.

### Results — read off `results.json`, stable across thresholds 0.45–0.60

| metric | template matching (1 exemplar) | tuned Hough circle detector |
|---|---|---|
| **globe valves localized, tight IoU ≥ 0.2** | **3/7** | **0/16 (all valves)** |
| balloon look-alike confusions | **0/8** | n/a |
| other in-region false positives | 2 | — |
| page-wide matches | 20 | — |

**Two findings, both verified by eye (`zoom_region1.png`, `zoom_region2.png`):**

1. **Appearance-based detection localizes valves that circle detection cannot — tightly.** 3/7 globe
   valves at IoU ≥ 0.2 with a single template, versus 0/16 for Hough at the same threshold. This is
   the first method in these experiments to put a *tight* box on a valve.
2. **The look-alike confusion the paper's Phase-1 YOLO suffered did NOT appear here — 0/8 balloons.**
   The distinctive `X` inside the globe valve separates it from plain balloons even with zero training.
   For *this* target the paper's hardest problem (discriminating from circular look-alikes) is
   comparatively easy; the adversarial-negative machinery buys less than it did for their symbol.

**The 4 misses are systematic, not random.** Across both regions the template matches the "50" header
globe valves (its own variant) and **misses every "20" branch globe valve** — a slightly different
size/context/orientation. This is precisely the failure mode the paper's **8-exemplar** set exists to
fix: one exemplar catches its own look; you need the orientation/size variants to get the rest. A
second "20-variant" template would very likely recover them.

## What this means for the project

- **Valves are localizable by symbol appearance — the blocker was the method, not the data.** Both
  prior experiments concluded the circle detector structurally cannot box a valve; this shows a
  per-symbol appearance detector can. That is the real lever for the valve/equipment recall gap.
- **The paper's synthetic-paste recipe routes around our #1 blocker (the labelling gap).** We have
  ground truth on one document only; the paste-augmentation pipeline manufactures labeled boxes from a
  handful of exemplars, so a learned detector does not wait on human annotation throughput.
- **Realistic path if pursued (a real project, not an afternoon):**
  1. Cut N orientation exemplars per symbol from our own sheets (globe, gate/bowtie, reducer,
     spectacle blind…), mirroring the paper's 8-per-symbol.
  2. Build the paste-augmentation generator (their Matlab step → Python + our existing `cv2`), output
     YOLO-format labels; add our sheet's artifacts to augmentation (highlighter, redaction, rotation,
     scan noise) or the synthetic→real gap will bite (their limitation #2).
  3. Train a modern small detector (YOLOv8/YOLO11-n or similar) — needs `ultralytics`+`torch`, a GPU,
     and the install this environment lacks.
  4. Score against this same `truth_data` with IoU, per symbol type — not a 5-instance eyeball.
- **Template matching itself is a cheap partial win, not the endpoint:** 3/7 with one template, 0
  look-alike FPs. Adding a few exemplars per symbol would lift recall with no training at all, and
  could be a stopgap — but it will not generalize across drawing styles the way a trained model does
  (the paper's whole motivation).

**Honest limits:** one page, 7 globe-valve instances, one template, one symbol class. Template matching
is a *proxy* for the paper's YOLO, not the paper's method — it under-states recall (no learned
invariance) and cannot be read as an upper bound on what a trained detector would achieve. It answers
"is the symbol localizable and separable from look-alikes here" — yes — not "what will YOLO score."

## Artifacts

| file | what |
|---|---|
| `detect_valve_template.py` | the test harness (multi-scale NCC + scoring + overlay) |
| `overlay_template_matches.png` | full page: green target globes, yellow look-alike balloons, blue matches |
| `zoom_region1.png`, `zoom_region2.png` | eyeball verification — matches on header valves, misses on "20" valves, 0 on balloons |
| `_template_globe_valve.png` | the 44×44 template used |
| `results.json` | the numbers above across thresholds 0.45–0.60 |
| `../multiscale-detection/_isarc2022_valve_paper.pdf` | the source paper (full text) |
