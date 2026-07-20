# Change Log

Every change made to this project by an AI agent (Claude), with what changed, why, and what was affected. Newest entries at the top. This file is maintained going forward for all future agent-made changes — not just code, but environment/dependency repairs too.

---

## 2026-07-19 — PP-OCRv5 / PaddleOCR 3.0 upgrade COMPLETED and wired in. OCR now runs on PP-OCRv5; render/symbol untouched.

Finished the upgrade the entry below paused. Disk is no longer full (~12 GB free), and `.venv-ocr5`
already had the full stack installed (`paddleocr 3.1.1`, `paddlepaddle 3.0.0`, `paddlex 3.1.3`,
Python 3.12), with PP-OCRv5 models cached in `~/.paddlex/official_models`. Verified against real tiles,
then flipped OCR over. Closes OCR audit finding #2 (`predict()` shape returned `[]`).

### What changed (code)
- **`server/scripts/paddle_ocr.py` — rewrote the result parser for the 3.x `predict()` / `OCRResult`
  shape.** `flatten_paddle_result` now handles the dict form (parallel `rec_texts` / `rec_scores` +
  per-line `rec_polys`, falling back to xyxy `rec_boxes`) AND still parses the legacy 2.x
  `[box,[text,conf]]` lists. Constructor uses the 3.x API with a TypeError fallback to the old ONNX/2.x
  constructor. **The `{ok, results:[{id, documentId, pageNumber, sourceTileId, rawText, cleanedText,
  bbox, confidence, provider}]}` JSON contract is unchanged.**
- **Pinned the PP-OCRv5 *mobile* det/rec models on purpose.** The 3.x default is the *server* pair,
  which on this CPU box did not finish a single tile in >13 min — a non-starter against the 60 s/tile
  timeout. Mobile measured **INIT 8.7 s + PREDICT 9.3 s ≈ 18 s/tile** and read **62 lines** off a real
  tile (`page-1-tile-1-1.png`: "CORROSION INHIBITOR", "00710200DPFM01069", …). `use_textline_orientation=True`
  is on (0/180 handling; PP-OCRv5 detection adds rotated/vertical — the audit-#5 lever).
- **Decoupled OCR's interpreter from render/symbol.** Added a `PYTHON_OCR` env var (falls back to
  `PYTHON`). `server/lib/pythonRunner.js` takes an optional `python` override; `server/lib/ocr.js`
  passes `process.env.PYTHON_OCR`. **Why:** `.venv-ocr5` has the paddle stack but NOT `fitz` (needed by
  `render_document.py`) or `torch`/`ultralytics` (needed by `detect_symbols_yolo.py`) — a global
  `PYTHON` flip would have silently broken rendering and symbol detection. `.env` now sets
  `PYTHON=.venv-ocr/bin/python3` (render/symbol, unchanged) and `PYTHON_OCR=.venv-ocr5/bin/python3` (OCR).
- **Docs:** `.env.example` documents both interpreters; `server/scripts/ocr-requirements.txt` now
  describes both envs (PP-OCRv5 `.venv-ocr5` + legacy render/symbol `.venv-ocr`).

### Verified
- `paddle_ocr.py` standalone on a real tile → `ok:true`, 62 results, sane tile-coord bboxes.
- End-to-end through `runOCR({appRoot, tile})` with `PYTHON_OCR` set → 62 results, confidence normalized
  0–100, bbox mapped to page coords, `provider:"paddleocr"`.
- Full JS unit suite: **117 passed, 0 failed**.

### Not done (out of scope / separate findings)
- Cross-tile OCR de-dup (audit #1), OCR-failure blast radius (#3), sequential-tile perf (#6), and full
  vertical-text recall tuning (#5 beyond enabling the classifier) are unchanged — separate work items.
- The broken partial from the prior attempt is now the working `.venv-ocr5`; nothing to delete.

## 2026-07-19 — Clarified: symbol model fine-tuning is NOT needed now, and the image dataset isn't downloaded anyway. Investigation only — no changes.

Question raised: "do we now need the data downloaded to fine-tune the symbol model?" Checked the on-disk state.

- **Current detector needs only `best.pt`, which is present** (`experiments/yolo-symbol-detection/raw/p-id-symbols/best.pt`,
  371 MB — the PRETRAINED `p-id-symbols` model, not fine-tuned). Inference requires no dataset. It is the
  working baseline (15–16/16 valve recall; confirmed "doing good").
- **Fine-tuning would still require downloading images.** The clone has labels + lists only — `labels.zip`
  (6.6 MB), `train.txt`, `val.txt`, `dataset.yaml`, plus `train.py`/`prepare_data.py` — but **zero image
  files**. `train.txt`/`val.txt` are lists of image PATHS; the actual images are not in the repo.
- **Blocked regardless: disk is 100% full**, so downloading the image set + training (torch + checkpoint
  scratch space) is not feasible until space is freed.
- **Decision: do not fine-tune now.** It is an optional precision lever — the only weakness the audit found in
  the pretrained model is noisy per-class LABELS (localization is strong), which fine-tuning would mainly help.
  Not today's bottleneck. Tasks #6/#8 (download + train) stay parked; pretrained `best.pt` is the honest
  "good enough" baseline.

## 2026-07-19 — PP-OCRv5 upgrade ATTEMPTED and PAUSED (disk full). No repo code/config changed; current OCR untouched.

Acted on the recommended lever from the audit entry below (upgrade PaddleOCR 2.7.3 -> PP-OCRv5 / 3.x). The
upgrade was started safely and then paused by operator decision because the machine ran out of disk. Logged
so the next attempt starts from the real state, not a guess.

### What we found before touching anything
- Current OCR env: `.venv-ocr` = **paddleocr 2.7.3 + paddlepaddle 2.6.2, Python 3.12.11** (PP-OCRv4-era ONNX
  models in `server/scripts/onnx-models/`). Platform: macOS arm64.
- arm64 wheels for the upgrade DO exist (paddlepaddle up to 3.3.1, paddleocr up to 3.7.0) — availability was
  never the blocker.

### What was actually attempted (deliberately non-destructive)
- Built a **parallel** venv `.venv-ocr5` (NOT touching the working `.venv-ocr`) and ran
  `pip install paddlepaddle==3.0.0 paddleocr==3.1.1`. Rationale: if 3.x failed on Apple Silicon, current OCR
  keeps working.
- Install died at the end with **`OSError: [Errno 28] No space left on device`**. `df /System/Volumes/Data`
  showed the data volume **100% full** (~380 MB free of 228 GB) — a machine-wide condition, not a repo issue.

### Why full paddleocr 3.x is a poor fit on this box anyway
`paddleocr==3.1.1` does not just pull `paddlepaddle` — it requires `paddlex[ie,multimodal,ocr,trans]`, which
drags in **langchain, openai, modelscope, scikit-learn, scipy, pandas, tokenizers** and more: realistically
**3–5 GB installed** for what should be plain OCR. That is a lot of permanent bloat to bolt onto the pipeline.

### Cleanup done this session (safe, reversible only)
- Purged the pip cache (regenerable): reclaimed ~620 MB -> ~1.0 GB free. Still not enough for the 3.x tree.
- A broken partial `extractiq/.venv-ocr5` (~147 MB) remains; the destructive-command gate blocks the agent from
  `rm -rf`, so it must be removed by the operator: `rm -rf extractiq/.venv-ocr5`.
- **No source file, no `.env`, no model, no `.venv-ocr` package was modified.** OCR still runs exactly as before.

### Decision: PAUSE until disk is sorted (operator choice)
Options put to the operator: (A) RapidOCR (onnxruntime) — same PP-OCRv5 det/rec/cls ONNX at ~100 MB footprint,
fits current disk, matches the existing `use_onnx` design, no paddle/langchain bloat [recommended]; (B) free
4–5 GB and do the literal `paddlepaddle==3.0.0 + paddleocr==3.1.1` install; (C) pause. **Operator chose (C).**

### For whoever resumes this
- Preferred path is almost certainly **RapidOCR** given this machine's disk reality; it gets the rotated-text +
  accuracy win without the multi-GB stack.
- EITHER path still requires rewriting `paddle_ocr.py`'s result parser for the 3.x `predict()` / `OCRResult`
  shape — which ALSO closes OCR audit finding #2 (`flatten_paddle_result` returns `[]` on the `predict()` dict
  shape). Verify against a real tile (`data/renders/*/tiles/page-1-tile-*.png`) before flipping `PYTHON`.
- Preserve the JSON contract `server/lib/ocr.js` consumes: `{ok:true, results:[{id, documentId, pageNumber,
  sourceTileId, rawText, cleanedText, bbox:{x,y,width,height}, confidence, provider}]}`, bbox in TILE coords.

## 2026-07-19 — OCR text-detection audit + research on available text models. Research/diagnosis only — no code changed.

Two separate audits (symbol detection vs OCR text detection) followed by an extensive online search for a
pretrained P&ID text model analogous to the `p-id-symbols` YOLO we adopted for symbols. Written down so the
next agent does not re-run the same searches or repeat the tempting-but-wrong "just find a P&ID text model" move.

### Audit findings — symbol detection (functionally good; risks are OPERATIONAL, not accuracy)

- **Weights live in a git-ignored `experiments/` path (HIGH, handover risk).** `detect_symbols_yolo.py`
  defaults `PID_YOLO_WEIGHTS` to `experiments/yolo-symbol-detection/raw/p-id-symbols/best.pt` (371 MB, not in
  the repo). `symbolDetection.js` even comments "server/ must not import from experiments/" while the default
  path points straight into it. On a fresh clone the script emits `YOLO_WEIGHTS_MISSING`, and `pipeline.js`
  swallows that as a **warning and continues OCR-only** — symbol detection silently vanishes on any other
  machine and the run still reports success. Most likely real-world regression.
- **371 MB checkpoint reloaded per page (MEDIUM, perf).** Each page is a fresh Python process, so
  `torch.hub.load` re-instantiates the model every page; first run also has a network dependency on
  `ultralytics/yolov5`. Fine for single-page P&IDs, heavy for multi-page.
- **One global `conf=0.25` across all 32 classes (LOW).** No per-class threshold. Not worth changing without
  per-class recall data. **Recommendation: do NOT touch the detector; relocate/document the weights and make
  the missing-weights case loud instead of a silent OCR-only fallback.**

### Audit findings — OCR text detection (the weaker system; real bugs live here)

1. **Overlapping tiles are OCR'd twice with no cross-tile de-duplication (HIGH).** `render_document.py` cuts
   the ~3969x2806 page into **12 tiles (4x3), 180 px overlap**; every tile is OCR'd and results are just
   concatenated (`ocrResults.push(...)`, no dedup). Text in a seam is read twice, and a tag straddling a seam
   is truncated differently in each tile -> two *different* partial strings that do NOT collapse (different
   text keys), so both feed candidate generation. `mergeDuplicateDetections` only runs **after** the LLM on
   validated rows — far too late to clean the OCR set the candidate builder sees.
2. **`predict()` result path is incompatible with the parser (HIGH, latent).** `paddle_ocr.py` calls
   `ocr.ocr(...)` if present else `ocr.predict(...)`, but `flatten_paddle_result` only understands the old
   `[box, [text, conf]]` list shape. PaddleOCR 3.x `predict()` returns dict-structured `OCRResult` objects ->
   parser returns `[]` -> **OCR silently yields zero text**. One `pip install -U paddleocr` from a silent wipe.
3. **OCR failure kills the whole document (MEDIUM, blast radius).** `pipeline.js` re-throws OCR errors (unlike
   symbol detection, which warns and continues). With 12 tiles/page, any single tile failure aborts the entire
   extraction.
4. **ONNX models passed as file paths to `*_model_dir` (MEDIUM, fragility).** `det_model_dir=det.onnx` is a
   file, not a dir; version-dependent, and the `TypeError` fallback won't catch a wrong-path failure at
   inference time.
5. **No 90 degree/270 degree text handling (MEDIUM, P&ID-specific recall).** `use_angle_cls=True` only resolves
   0/180 per line — it does NOT read vertically-rotated text, which P&IDs use constantly. A whole class of real
   tags is systematically missed.
6. **OCR tiles run strictly sequentially (LOW, perf).** One Python process per tile, serial, 60 s timeout each.

### Research — is there a drop-in pretrained P&ID TEXT model like the symbol one? NO.

The `p-id-symbols` YOLO was a lucky find: a domain-specific model trained on P&ID symbols. **That analog does
not exist for text.** Every serious P&ID digitization paper reads text with a *general-purpose* engine, and
most treat text as an auxiliary step, not a scored task:

- **Digitize-PID** (Paliwal et al., arXiv 2109.03794; ships the public 500-sheet *Dataset-P&ID*): text via
  **CRAFT detector + Tesseract recognizer**. No P&ID-specific text weights.
- **PID2Graph / "Engineering Diagrams to Graphs" transformer** (arXiv 2411.13929, 2024): **CRAFT via EasyOCR**,
  and explicitly states text detection "serves as an auxiliary mechanism for filtering purposes only, rather
  than being evaluated" — they don't even score it.
- **High-density P&ID recognition** (Expert Systems w/ Applications, S0957417421007661, "industrially
  applicable level"): ~**90% text-string detection / 86% recognition** via a general CNN detector + OCR, tuned
  per-project.

**Conclusion: the right move for ExtractIQ is not "find a P&ID text model" — it is "pick the strongest general
text engine and configure it for our constraints" (tiny ~30 px glyphs, dense, rotated tags). That is exactly
what the SOTA P&ID systems themselves do.** We are already in the right family (PaddleOCR); the levers are
version and configuration.

### Options surveyed (with the P&ID fit / watch-out for each)

- **A — Upgrade the engine we already have (recommended, lowest risk).** **PaddleOCR 3.0 / PP-OCRv5** (May
  2025): **+13 pp end-to-end** over PP-OCRv4 (roughly our current ONNX generation); explicitly adds **vertical,
  rotated, curved** text detection (directly fixes audit #5); ships a **text-line orientation classifier**
  (PP-LCNet_x1_0_textline_ori, 99.42%) that handles the 90/270 tags `use_angle_cls` misses; default det+rec
  upgraded mobile -> server. Same DBNet+SVTR family, so it is an in-place model swap in `paddle_ocr.py`.
  Refs: arXiv 2507.05595; PP-OCRv5 docs; `PaddlePaddle/PP-OCRv5_server_det` on Hugging Face.
- **B — Detection models the P&ID papers actually trust.** **CRAFT** (small/dense/arbitrarily-rotated regions;
  used by Digitize-PID and PID2Graph; easiest via EasyOCR) and **DBNet/DBNet++** (segmentation-based, what
  Paddle uses internally). CRAFT is the most "validated-on-P&IDs" detector to bench head-to-head.
- **C — Modern general engines to benchmark.** **Surya OCR** — SOTA dense-page line detection (83.3% olmOCR-
  bench, best <3B params) but **~290 s/img on CPU**, a non-starter for our 12-tiles/page CPU flow without a
  GPU. **docTR** (Mindee) — rotation-aware, self-contained, slightly lower throughput. **OpenOCR / SVTRv2**
  (ICCV 2025, beats PP-OCRv4 by 4.5% recognition) — SOTA recognizer, more integration work. **MMOCR** — widest
  model zoo, heavier framework.
- **D — Closest domain-specific packaged system: eDOCr** (GitHub javvi51/eDOCr, **MIT**). Pip-installable OCR
  *for mechanical engineering drawings* (keras-ocr based; pretrained recognizers for dimensions, info-blocks,
  GD&T). Caveat: tuned for **mechanical part drawings, not P&IDs**, so its recognizers won't match our tag
  grammar out of the box — but its box-detection + custom-alphabet training tooling is reusable if we ever want
  a P&ID-tag-specific recognizer.

### Recommended order (deferred — no code changed here)

1. **Upgrade to PaddleOCR PP-OCRv5 / 3.0** and enable the text-line orientation classifier — same engine family,
   minimal code change, and the only option that directly fixes the rotated-tag recall gap while adding +13 pp.
2. **Benchmark CRAFT (via EasyOCR) as the detector** against the ground-truth page before committing.
3. **Skip Surya** on CPU (290 s/img).
4. **Keep recognition swap (SVTRv2/PARSeq) as a later lever**, only if recognition — not detection — is the
   bottleneck after the v5 upgrade.
5. Independently, fix the two OCR bugs that bite regardless of engine: **seam-dedup (audit #1)** and
   **`flatten_paddle_result` hardening for the `predict()` shape (audit #2)**.

Raw evidence: web search + paper reads on 2026-07-19 (Digitize-PID, PID2Graph transformer, high-density P&ID
ESWA paper, PaddleOCR 3.0 technical report, eDOCr/OpenOCR/docTR/MMOCR repos, 2026 OCR-engine comparisons).

## 2026-07-19 — Fixed the real "open a document, see 0 rows" bug (rows now load on select)

The recurring "0 rows" a viewer saw when opening a processed drawing was **not only a stale tab** — it
was a genuine gap: the client only ever populated the register from a live `runExtraction()` call. When
you selected a previously-processed document, `resetReviewState()` cleared `rows` to `[]` and nothing
reloaded the stored extractions, so the table stayed empty even though the DB held them. Every doc
looked "broken" until you re-ran the (paid) pipeline.

**Fix (no pipeline re-run, no LLM cost):**
- `server/index.js` — new read-only route `GET /api/documents/:id/rows`. Returns the document's stored
  `validated_extractions` (all pages) shaped **identically** to `/process`'s `result.rows` via the
  existing `mapReviewItemToLegacyRow`, so the client treats them the same. Imports `getPages` +
  `getValidatedExtractions` (the latter added last session) from storage.
- `src/main.tsx` — added `loadStoredRows(documentId)` and a `useEffect` keyed on `source?.documentId`
  that calls it once per document open. `runExtraction()` still overwrites with the live result on the
  same doc, so no conflict.

**Verified (headless, real DB/endpoints the UI calls):** `/rows` → HTTP 200; returns 141 rows for
`doc-…em1pohi9` and 124 for `doc-…qdvbvy05` with correct row shape (tag, sourcePage, sourceType,
confidenceScore). `tsc --noEmit` clean; Vite transforms `main.tsx` with HTTP 200 (no compile error);
frontend serves `<title>ExtractIQ</title>`. Backend was restarted to pick up the new route.

**Effect for the user:** open any processed document in the app (hard-refresh once to load the new
client bundle) and its register now fills immediately — no re-extraction, no waiting, no "0 rows".

## 2026-07-19 — Full 9-doc re-extraction with YOLO live + scored the one ground-truth doc

Ran the full pipeline (render→OCR→YOLO→LLM) on all 9 image documents via the running app; all returned
HTTP 200 and produced rows (729 validated rows total, 1248 YOLO symbols). Confirmed the app serves them
(overlays API returns the persisted rows + symbols per doc).

**Scored the one document with a ground-truth register** (Example P&ID, 103-row manager register, 86
distinct tags) using the committed `scripts/scoreGroundTruth.mjs` exports against the live DB rows —
NOT the answer key leaking into the pipeline; the scorer reads the register at runtime and `server/`
imports nothing from it.

| Example-P&ID run | rows | precision | recall | F1 |
|---|---|---|---|---|
| single-run (this sweep, COLLAPSED) | 21 | 0.190 | 0.047 | 0.075 |
| **3-run review (union recovery)** | **39** | **0.615** | **0.279** | **0.384** |

- The single run collapsed (documented LLM variance: model omits `unknown`-category rows). Multi-run
  review recovered it 21→39 rows, 4→24 true positives — exactly what that mode is for.
- **The other 8 documents have NO ground truth; their correctness is unmeasured** — row counts are
  volume, not accuracy. Do not quote an accuracy number for them.
- **YOLO did NOT move register recall.** Recall is text/OCR + LLM bound; symbols only add candidates.
  YOLO's proven win remains symbol localization (task #13), not tag recall. Recall 0.279 sits below the
  ~0.65 OCR ceiling / ~0.78 printable-tag ceiling — recoverable recall is being left on the table
  (OCR yield loss + candidates not converted to rows), independent of the detector.

**Operational note (not a bug):** the review UI does not auto-refresh the register after a reprocess,
so a viewer watching a doc mid-run sees the intermediate "0/1 rows" state while `replaceDocument-
ProcessingData` clears then refills. The backend/overlays API always serve the true count (verified
doc-…qdvbvy05 = 124 rows live while the tab showed 0). A hard refresh shows the real state; an
auto-refresh-after-processing hook in `src/main.tsx` would remove the confusion.

## 2026-07-19 — YOLO detector wired into the live app + surfaced in the review UI (Tasks #9, #11)

Integrated the task-#13 pretrained YOLOv5 detector end-to-end so it runs inside the real pipeline and
its detections are visible on the drawing, then verified the running site serves them.

**Server.**
- `server/scripts/detect_symbols_yolo.py` — production detector: SAME CLI + JSON contract as
  `detect_symbols.py` (drop-in), tiled native-resolution inference + class-agnostic NMS, maps the 33
  YOLOv5 classes → ExtractIQ `group`/`type`. Emits `{ok, symbols:[{type,group,bbox,confidence,id}]}`.
- `server/lib/symbolDetection.js` — now calls the YOLO script by default; `SYMBOL_DETECTOR=classical`
  falls back to the OpenCV detector. Timeout raised to 300 s (tiled CPU inference is slow).
- `server/lib/storage.js` — new `symbol_detections` table + `insertSymbolDetection` /
  `replaceDocumentSymbols`; cleared in `replaceDocumentProcessingData`; `getOverlays` now returns a
  `symbols` array so the overlay API carries them.
- `server/lib/pipeline.js` — persists detected symbols per page after detection.

**Client (`src/main.tsx`, `src/styles.css`).** Added a `symbols` overlay layer: `SymbolOverlayItem`
type, a `symbolBoxes` toggle, an orange render layer in `DebugOverlayLayer`, and a **"Symbols (YOLO)"**
button in the layers menu with a live count. Toggle it on a document to see the detection boxes.

**Backfill utility (`scripts/backfillSymbols.mjs`).** Re-runs ONLY symbol detection over already-stored
documents (no OCR, no paid LLM) and persists the rows — so existing docs light up without a full,
cost-bearing reprocess. It also repairs a stale-path issue: the DB holds absolute image paths from the
repo's former location (`P&ID AI 2` → `PID_AI_2`); the script falls back to the appRoot-relative render
path when the stored one is gone.

**Bug fixed mid-run.** The symbol `id` (`sym-<type>-<x>-<y>`) is a DB primary key and collided when two
same-type symbols rounded to the same point after NMS, aborting a page's insert (3 docs got 0 symbols).
Appended the enumeration index to the id; re-backfill then persisted all docs.

**Verified working (headless, same endpoints the UI calls).**
- Frontend `127.0.0.1:5173/` → HTTP 200, serves `<title>ExtractIQ</title>` (a stale Vite instance was
  404-ing on `/` and `/index.html`; restarted the dev server to fix).
- Backend `127.0.0.1:5174/api/health` → 200; backend restarted on the new code (table auto-migrated).
- Overlays API for a real doc returns the persisted YOLO symbols (e.g. 120 on `…-6hpo9h7w`: 19 valves,
  55 instruments, 8 flanges, reducers…), tight bboxes, confidence 91–94.
- Typecheck clean; 117/117 tests pass.
- Backfill populated **1248 symbols across all 9 image documents** (67–207 each). The GT page
  (`…-w7og0evs`) reports 183 — byte-for-byte the same count as the standalone task-#13 run, so the
  in-app path and the offline eval agree.

**Not done / caveat.** Class labels remain noisy (task #13) — the overlay shows the model's raw `type`,
which is right on localization but not always on the fine class. The Chrome-extension walkthrough the
user asked for is still pending only because the browser extension is not yet paired to the session;
the site itself is confirmed serving symbols.

## 2026-07-19 — BREAKTHROUGH: pretrained YOLOv5 (ch-hristov best.pt) clears the valve wall — retraining NOT required (Task #13)

**The question this answered.** Before spending on a Kaggle retrain, task #13 asked: does the *off-the-shelf*
`best.pt` from `ch-hristov/p-id-symbols` already beat our broken classical detector on our own held-out
page? Credential-free, no training. **Answer: yes, decisively.** The valve recall the classical detector
could never produce (0/16 at any real IoU) is now **15–16/16**.

**What was done.**
- Cloned `github.com/ch-hristov/p-id-symbols` (AGPL-3.0) into the git-ignored `raw/` (verified ignored
  from the parent repo's view — the 1.5 GB checkout + 371 MB `best.pt` cannot be committed). It ships a
  YOLOv5m checkpoint (267 layers, 46.3 M params) and a 33-class `dataset.yaml` (valves, reducer,
  flange/nozzle, instruments, blinds…).
- The checkpoint is a *classic* YOLOv5 pickle — it references the yolov5 repo's `models` module, so
  `ultralytics.YOLO()` cannot unpickle it (`ModuleNotFoundError: No module named 'models'`). Loaded it
  instead via `torch.hub.load('ultralytics/yolov5', 'custom', …)`, which supplies that module. Loads clean
  on the existing `.venv-ocr` (torch 2.13.0, CPU).
- New standalone bridge `experiments/yolo-symbol-detection/eval_pretrained.py`: because the page is
  3969×2806 and symbols are ~30 px, a single downscaled pass would erase them, so it **tiles the page**
  (1024 px, 256 px overlap) and runs each tile at native resolution, maps boxes back to full-page px, and
  de-duplicates the seams with a class-agnostic NMS. Emits the exact schema `score_iou.py` consumes.
  324 raw dets → **183** after NMS.

**Scored with the committed IoU scorer (`experiments/multiscale-detection/score_iou.py`) — same GT, same
rules as the 2026-07-18 baseline. This is apples-to-apples:**

| group | pretrained best.pt (IoU≥0.2 / ≥0.5) | classical baseline (IoU≥0.2 / ≥0.5) |
|---|---|---|
| **valves** | **1.000 (16/16) / 0.938 (15/16)** | **0.000 / 0.000** |
| balloons | 1.000 (8/8) / 1.000 (8/8) | 1.000 / 1.000 |
| line-labels | 0.143 (1/7) / 0.000 | 0.000 (correct — not symbols) |
| in-region precision | 0.543 / 0.500 | 0.727 |
| FP-zone junk | 3 | 3 |

**Honest reading of the numbers.**
- **Recall is the headline and it is real.** The scorer matches boxes to truth *class-agnostically* by
  overlap, so a valve counts only when a box lands tightly on it — 15/16 valves at the strict IoU≥0.5 is
  genuine localization, not a labelling artifact. This is the exact bar the 07-18 baseline set (0/16) and
  it is cleared.
- **The class labels are noisy — do not trust them yet.** The model over-predicts `sight_glass` (38) and
  `Instrument_Panel` (32) across the page and mislabels many valves. Localization ≫ classification quality.
- **Precision 0.50 in-region is understated.** Of the 23 "unmatched" in-region boxes, several are *real*
  P&ID symbols our truth never annotated — 6 Reducers, 1 Flange_or_Nozzle, 4 Flow_Arrows,
  Pipe_Insulation — not junk. Truth only enumerates valves/balloons/line-labels, so correct detections of
  other symbol types are scored as false positives. True precision on "is this a symbol at all" is higher
  than 0.50; the number to improve is *class* precision, which is a fine-tuning concern, not a blocker.

**Recommendation / what this unblocks.**
- **Do NOT request Kaggle credentials for a from-scratch retrain to hit the recall goal — it's already met.**
  The remaining work is (a) confirming the AGPL/dataset license terms for shipping (still the one open
  gate), and (b) OPTIONALLY fine-tuning to ExtractIQ's own class taxonomy to sharpen class labels, if the
  pipeline needs trustworthy per-symbol types rather than just localization.
- Next integration step (task #9) is now viable: wrap this tiled-inference path as a detector the
  ExtractIQ pipeline can call, mapping the 33 YOLOv5 classes → ExtractIQ's symbol vocabulary.
- Artifacts: `experiments/yolo-symbol-detection/eval_pretrained.py` (bridge, committed) and
  `pretrained_symbols.json` (183 detections, this run). Weights stay in git-ignored `raw/`.

---

## 2026-07-18 — Cleanup: removed stale Python bytecode cache

Deleted `experiments/multiscale-detection/__pycache__/` (compiled `.pyc` files for `tune_hough.py`,
`truth_data.py`, `score_iou.py`). Reason: build artifact, already covered by the parent repo's
`.gitignore` (`__pycache__/`), never git-tracked, regenerated automatically on next import — zero
information loss. No other files in `experiments/` were touched: each experiment folder has its own
`FINDINGS.md`/`*_experiment.md` write-up and is actively referenced (by its own scripts, and in the
case of `vision-flange-probe`, by this changelog), so none of it qualifies as unreferenced scratch.

## 2026-07-18 — QA: reusable IoU precision/recall scorer + committed detector baseline

**What was added.** `experiments/multiscale-detection/score_iou.py` — a small standalone scorer for the
YOLO-detector migration. It imports `truth_data.py` (reuses `as_rect`, the truth lists, and the FP-zone
helpers — no reinvention) and takes any detector symbols JSON (`{"ok":true,"symbols":[{type,bbox,confidence}]}`).
It reports, per symbol group (balloons / valves / line-labels), recall & precision under **greedy one-to-one
IoU matching** at **IoU>=0.2** and **IoU>=0.5**, plus in-region precision (denominator = detections whose
centre falls in an annotated region, the only judgeable boxes) and FP-zone junk counts. The legacy
generous centre-hit recall (`truth_data.hits`) is printed as a reference column so numbers stay comparable
to the historical figures in `metrics.json`.

**Why IoU on top of the existing centre-hit test.** `analyze_and_overlay.py` scores centre-in-either-rect,
which measures localization, not box tightness — one giant box over a region scores as well as tight
per-symbol boxes. A trained detector must be judged on the tighter question or the metric can be gamed.

**Scorer self-validated** (inline checks, all pass): perfect detector → recall 1.000 / precision 1.000 at
both thresholds; IoU math (half-x-overlap = 0.333, disjoint = 0.0); double-count → 1 TP + 1 FP, never 2 TPs;
a 3x-wide box matches at 0.2 (IoU 0.33) but is correctly rejected at 0.5.

**BASELINE established (classical-CV detector, committed outputs) — the number every future change is scored against:**

| detector | balloons R (IoU>=0.2/0.5) | valves R (IoU) | valves R (centre-hit ref) | in-region precision | FP-zone junk |
|---|---|---|---|---|---|
| `baseline_symbols.json`   | 1.000 (8/8) | 0.000 (0/16) | 1/16 | 0.727 (8/11) | 3 |
| `multiscale_symbols.json` | 1.000 (8/8) | 0.000 (0/16) | 5/16 | 0.571 (8/14) | 4 |

**The honest signal this makes visible:** balloons are solved (8/8 even at IoU>=0.5). Valves are NOT —
IoU-based valve recall is **0/16** on both detectors, because the classical detector's valve boxes are
94–166 px wide against truth widths of 29–40 px. The generous centre-hit test's "5/16" is localization
only; no valve box is actually the right size. This 0/16 is the bar the YOLO detector has to clear.
Line-labels are correctly detected 0/7 (they are not symbols; any hit there would be a false positive).

## 2026-07-16 — EXPERIMENT: targeted vision pass for untagged flanges (standalone, NOT integrated) + UI fix: connectivity badge now reflects backend reachability

Two unrelated pieces of work in one session. The vision pass is a scoped experiment that touches no
pipeline code. The UI fix is a genuine bug in the running app.

### A. Vision-pass experiment (standalone — `experiments/vision-flange-probe/`)

**What was asked:** test whether a targeted vision pass can recover the 34% structural untagged-register
gap (35/103 rows unreachable by any text path). Test only; no integration. Full write-up in
`experiments/vision-flange-probe/FINDINGS.md`, raw output in `results.json`, crops in `crops/`.

**Ground truth located.** The real manager register — `P&ID data extraction/Context/Example P&ID output -
Sent for AI 2.xlsx`, `Sheet2`, 103 rows — was found and read (it was not committed as data before; the
34% finding lived only in prose here). Composition confirmed against it: the 16 `Tag=N/A` rows are exactly
**13 Flange + 3 double-block-&-bleed monoflange**; the other 19 unrecoverable rows are flange serials
`360.1.209…227` present in the register but printed nowhere on the drawing. `Reference equipment` on all
16 is just "Seal Gas Super Heaters" — **no spatial locator**, so no shortcut to the flange positions.

**What was run.** `probe.py` auto-derives candidate regions from OCR (step 1): every printed `FL` marker +
DN-transition label, deduped. `detect_symbols.py` cannot find flanges (circles + valve polygons only), and
the flange serials are not printed, so these printed anchors are the only automatic candidate source. Each
region → crop (±190 px) → OpenAI `gpt-5.4-mini` vision → `{symbol_type, visible_text, confidence}`.
**Authoritative run: 25 regions** (6 flange + 17 reducer after dedup + 2 controls).

**Real numbers (full sweep, `results.json`).**
- Flange type accuracy: **3/6 (50%)** — identical `25 FL` clusters typed "flange" in some crops, "valve"
  in others. Reducer regions 0/17 typed "reducer" (called valve/PSV/instrument). Type output is noisy.
- Text read: essentially every crop read the printed text — but that is just OCR, already available.
- **Serial recovery: 0/25.** No crop produced a flange serial, because none is printed. Confirms the
  structural ceiling: vision recovers `flange + DN`, never the register serial.
- Mapping to the 35 GT rows (honest): only ~8 are *locatable* (the `FL` text markers); 27 have no printed
  anchor and no distinctive glyph, so they cannot be cropped without solving detection first. Effective
  recovery ≈ **4/35 correct type, 0/35 tag.**
- False positives: instrument-balloon control missed (→pipe-only); blank control correct; reducers
  routinely mis-typed as valves.
- Cost/latency (measured): **332 in / ~25 out tokens, ≈$0.00013, 1.2–1.7 s per call**. Whole document:
  **25 calls, $0.0033, ~30 s.** Production 10k docs ≈ **$33**. Cost is not the barrier. (Pricing assumed
  $0.25/$2.00 per 1M in/out; token counts are real, rescale if pricing differs.)

**Recommendation: do NOT pursue a vision-LLM flange pass to close this gap.**
- It cannot recover the 19 serial-flanges (numbers aren't on the drawing — unrecoverable by *any* pass).
- For the 16 N/A rows the best output is "flange, DN X, Tag=N/A", which is exactly what the human already
  records — recoverable, but only if you can *locate* the flange first.
- Re: the "cheap CV flange detector" idea — the flange has **no distinctive geometric glyph** here; it is
  an `FL` text label + a pipe node, entangled with reducer bowties. A "line-pair across a pipe" heuristic
  would be unreliable and fire on reducers. The cheapest real signal is the OCR `FL` token (free) — but
  only 8 exist for ~32 flanges. **Localization, not classification or cost, is the true blocker.**

### B. UI fix — connectivity badge (`src/main.tsx`)

**Symptom (from user screenshot):** app at `127.0.0.1:5175` showed "Failed to fetch" / "No page rendered"
while the header still showed a green **"Connected"** badge. **Root cause:** the badge's
`checkConnectivity()` pings `gstatic.com/generate_204` — i.e. it measures *internet*, not the ExtractIQ
backend. The backend (port 5174) was simply not running, so every API fetch failed, but the badge stayed
green and hid that. (CORS was fine — it already echoes any `127.0.0.1:<port>` origin; the 5175 vs 5173
drift was just stale Vite instances.)

**Fix:** added `apiReachable` state driven by `refreshHealth()` (`/api/health`), added `refreshHealth` to
the 30 s poll, and made the badge show **"API offline"** with an actionable tooltip
(`start the backend with npm run dev`) whenever the backend is unreachable. Typecheck clean (`tsc
--noEmit` exit 0). No backend/pipeline code changed. Verified the API layer directly: `/api/health`,
CORS echo for origin 5175, and `/api/documents/file` all return 200 (`application/pdf`, 375 KB) — the PDF
render path works once the backend is up.

## 2026-07-16 — FULL APPLICATION AUDIT (diagnosis only — NO CODE CHANGED). Honest current-state assessment post-commit.

Requested audit of the whole application as it stands now — not a history recap. Everything below was
re-verified live against the committed tree today; confidence level is stated on every claim. **No source,
tests, or config were modified by this task.**

### 1. Git / commit state — CLEAN
- `git status` = clean working tree. Branch `main`, HEAD `31e156d`. Nothing uncommitted, nothing to lose.
- The repo has exactly **6 commits total**; the 5 above the baseline are all from today (2026-07-16
  09:15–09:50), committing work done 07-14/07-15 plus today's vocab fix:
  - `7a46021` feat: union/any-hit recovery in the multi-run review layer
  - `7f7ce74` fix: repair tags before the gate; model self-rejection advisory not deleting (Phase 0 + repair-ordering)
  - `abaf125` docs: second-collapse-mode verdict, union recovery, Phase-1.5 fixes
  - `73824d5` fix: derive register Source type/subtype from tag function code
  - `31e156d` docs: symbol-detection gap — the cap-raise is a trap
- Note: `extractiq/.git.disabled` — the app is tracked by the PARENT repo, not its own. Fine, but worth knowing.

### 2. Current real performance — VERIFIED reproducible without a fresh spend
The scored tag path (`candidates.js`, `validation.js`) has **one commit in its history (the baseline)** —
byte-identical to what the 2026-07-15 repair-ordering-only sweep measured. Today's later commits touch only
unscored columns (vocab) and telemetry. **So the sweep numbers stand on the committed tree; no new live run
was warranted (flagged and skipped to avoid API spend).**
- **N=5 mean (committed config = Phase 0 + repair-ordering, balloon reverted): P 0.446, R 0.430, F1 0.437,
  88 rows/run, 0/5 collapses.** Per-run range P 0.410–0.506, R 0.384–0.465. **Confidence: solid.**
- **OCR ceiling: recall 0.651 vs the 86 tagged GT rows; 0.544 vs all 103.** Current recall 0.430 → **~0.221
  recall is lost DOWNSTREAM of OCR** (balloon-partial + glyph-corruption yield loss). **Confidence: solid.**
- **Collapse status: 0/10 across two balloon-reverted sweeps → "NOT REPRODUCED," not "fixed."** Root cause is
  mechanism (a): on a collapse the LLM omits the `unknown`-category rows; the deterministic gate is not the
  killer. The collapse was tied to the reverted balloon fix's enlarged candidate set (152→174). It is rare
  now, NOT proven eliminated. **Confidence: mechanism solid; "cured" would be false.**

### 3. Pipeline stage-by-stage health
| Stage | State | Evidence / note |
|---|---|---|
| Page render | solid | 9 pages rendered on disk; no known issues |
| OCR | solid, NOT the bottleneck | 83.6% hit-rate on text that exists; sequential + no coverage logging (DEBUG_MAP #13, low) |
| Symbol detection | **known-broken (equipment); precision-capped (instruments)** | Only 2 CV detectors; zero pump/tank/compressor/HX shape detection. 80/page cap is binding but the clipped band is detector FALSE POSITIVES (552–1050 raw circles/page), so raising it is a precision-destroying trap (2026-07-16). |
| Candidate generation | solid (balloon reverted) | balloon subset-search reverted; `candidates.js` = baseline |
| LLM validation | plausible/working, cost-bearing | gpt-5.4-mini, temp 0; hard-capped 160 candidates. Self-rejection now advisory (Phase 0) — verified live keeping 39/45 unknown rows |
| Deterministic gate | solid | `validation.js` byte-identical baseline; keeps 38–45 of 56–69 unknown rows, rejects only for legit reasons |
| Duplicate merge | plausible; metric was disputed | geometric IoU merge; DEBUG_MAP #4 scorer-vs-code disagreement predates ground truth — needs a refresh pass |
| Row mapping / vocab | touched today, tag-derived | Source type/subtype now from function code; six columns deliberately blank; **unscored** so no metric proof, only unit tests (117/117) |
| Storage | solid | sqlite round-trips tested; `replaceDocumentProcessingData` clears derived rows only |
| UI / review layer | plausible | union recovery + `recoveredByUnion` flag surfaced; not re-driven in a live browser this audit |

### 4. Open issues, prioritized (consolidated; DEBUG_MAP is STALE — last verified 2026-07-12)
- **P0 — Ground-truth labelling gap (DEBUG_MAP #1).** Only ONE document has a GT register (103 rows). Recall
  is a number on exactly one drawing; generalisation is unmeasured.
- **P0 — Symbol/equipment detection (#5).** The real recall lever AND the honest fix is detector precision +
  new equipment detectors, which needs live-CV tuning, not a blind edit. Deferred on purpose.
- **P1 — NVIDIA path 100% broken (#3).** `extra_body`/`chat_template_kwargs` STILL at `openaiValidation.js:212`
  (a Python-SDK idiom sent raw over fetch → 400). Confirmed present today. `skipped` STILL soft-warns
  (`pipeline.js:130`) — recommendation to make it a hard error NOT done. `temperature: 0.2` on NVIDIA (#8) also live.
- **P1 — 34% structural untagged-register gap.** 19 flange numeric tags never printed on the drawing + 16
  `Tag=N/A` flanges/monoflanges = 35/103 unreachable by ANY text path. Needs symbol detection + numbering.
- **P2 — Vocabulary/schema mismatch (partially addressed today).** F/V/Vi/Vs Source-type codes now derived;
  subtype taxonomy derived for known function codes; flange subtypes + six constant columns still blank by design.
- **P2 — Confidence thresholds are uncalibrated magic numbers (#10), methane enum has 4 copies (#7),
  no `max_output_tokens` (#12), OCR coverage logging missing (#13).** All small, all open.
- **STALE-DOC FLAG:** DEBUG_MAP #9 (demo fallback) reads "Not fixed / still reachable" but
  `buildDemoExtraction()` was **DELETED** — `index.js` now fails loudly with no key. Row is WRONG and needs closing.
  DEBUG_MAP as a whole predates the ground-truth era and needs a re-verification pass.
- **TODO/FIXME in code: zero.** Clean.

### 5. Test suite — 117/117 pass, build clean
Real mutation-tested regression tests (proven to catch a specific bug): `tagRepair`, `registerVocabulary`
(mutation-verified 6/6), `reviewAgreement`/`ocrYieldFixes` (union + repair-ordering, mutation-verified),
`modelSelfRejection`, `registerMembership`, `duplicateMerge`. Behaviour-only (assert current output, no
mutation proof): parts of `storage`, `coordinates`, `confidence`, `candidates`, `stages`. **No integration
test drives a real /process end to end** — the live sweeps are the only integration signal and they are manual + paid.

### 6. Cost — no tracking data exists (best-effort estimate)
No cost/token ledger in the repo. **OpenAI gpt-5.4-mini spend is small** — order **$5–25** total: mini pricing,
~200–300 documented `/process` runs (23-run baseline pass, several N=5 sweeps, 30-run stability measurements),
~25K tokens each. **The dominant, unmeasured cost is Claude Code agent tokens** over 33 active days
(2026-06-13 → today) of Opus-heavy multi-file diagnosis — genuinely not quantifiable without session token logs.
Burn rate is bounded by the pattern: expensive work is human-gated live sweeps, and those are used sparingly
and flagged before spending. That discipline is holding.

### 7. Path to local model — FAR
Seed label store = `candidate_agreement_labels`: **29 rows, from a SINGLE document, all created 2026-07-12.**
High-agreement multi-run labels, good quality per row, but the volume is ~2 orders of magnitude short of even a
fine-tune, and single-document coverage means zero diversity. **Honest verdict: not usable for model training in
any form today** — it is a proof-of-mechanism for the labelling pipeline, not a dataset. The blocker is the same
as #1: labelling throughput.

### 8. Overall verdict
- **Closer to production-ready than the last audit? Marginally, on TRUST — not on accuracy.** The wins are the
  silent-failure closures (self-rejection hard-delete, demo fabrication, repair-before-gate) and the honesty
  infrastructure (mutation tests, ground-truth scorer, union recovery). Measured accuracy (P 0.45 / R 0.43 on one
  document) is essentially where it was after Phase 0 — the regression was found and reverted, net motion ≈ 0.
- **Single biggest remaining risk: generalisation is unmeasured.** Every accuracy number lives on ONE drawing.
  The pipeline could be materially worse on the other 7 documents and nothing would currently detect it.
- **Single most valuable next step: close the ground-truth gap (#1) on 2–3 more documents (region-level labelling).**
  It unblocks #2/#5/#10/#11, converts "works on one drawing" into a real measurement, and is the only thing that
  turns the seed-label path from a demo into a dataset. It is human labelling effort, not code — which is exactly
  why it keeps being deferred, and exactly why it is now the top of the list.

Raw evidence: `git log/status`, `npm test` (117/117), `npm run build` (clean), live `grep` of NVIDIA/demo paths,
sqlite counts on `data/extractiq.sqlite`. No live LLM sweep run (deliberately, to avoid spend).

---

## 2026-07-16 — Symbol-detection gap investigated with LIVE evidence: the obvious "raise the 80-cap" fix is a TRAP. Diagnosis only — no detector code changed, on purpose.

Investigated the symbol-detection gap (ranked the #1 recall lever in the 2026-07-12 diagnosis). Ran the
real `detect_symbols.py` against on-disk full-page renders (cv2 4.6.0 available locally) instead of
reasoning from the code alone. The live data changes the recommendation.

### The 80-per-page cap IS binding — confirmed live
`detect_instrument_circles` returns `dedupe_symbols(...)[:80]`. Ran it on 4 real page renders:
`instrument_circle` came back at exactly **80 on 3 of the 4** — the cap is hit, as the prior diagnosis
suspected.

### But "dropped = real instruments" is FALSE — the detector over-fires ~5–13x
Instrumented the circle detector without the caps on 6 real pages. Raw HoughCircles output:
**552, 376, 548, 776, 2, 1050** circles per page. A single P&ID sheet realistically carries dozens to
~150 instrument bubbles, **not 550–1050** — `param2=18` (a low accumulator threshold) makes the detector
fire on text loops, symbol fragments, and noise. So the circles beyond the cap are **not** a pile of
missed real instruments; they are mostly the detector's own false positives.

The real code only ever considers the **120 strongest** raw circles (`circles[0][:120]`, ordered by Hough
accumulator strength), dedupes, then clips to 80. So the clipped band is circles ranked ~80–120 by
strength — **weak-accumulator detections of unverified realness**, not confirmed instruments.

### Why raising the cap would HURT, not help
Downstream, `symbolCandidates()` keeps a detected symbol only if it has nearby OCR text, and the LLM
validator is hard-capped at 160 candidates (`openaiValidation.js`, 32 for NVIDIA). Flooding the pool with
hundreds of extra low-confidence circles would (a) manufacture false positives wherever a weak circle
happens to sit near any text, and (b) crowd real tagged candidates out against the 160-cap. Raising the
cap is a **precision-destroying, recall-neutral** move dressed up as a recall win — exactly the
clean-looking-but-wrong trap this log exists to catch. **It must not be done.**

### The honest fix (deferred — needs live CV verification, not a blind edit)
The lever is detector PRECISION, not the cap: tighten the circle detector (raise `param2`, add a
circularity / fill-ratio test so text loops stop registering) and add the missing equipment detectors
(pumps/tanks/heat exchangers, which have zero shape detection today). Both require tuning and verification
against the actual drawing — you have to SEE which detections land on real symbols — which is a dedicated
live-CV effort with a measurement budget, not a change that can be validated from unit tests or counts
alone. Attempting it blind would reintroduce the same unverifiable-guess failure mode.

Also left unchanged deliberately: `symbolCandidates()`'s `nearby.length === 0 → continue`. It looks like a
recall bug ("a detected shape with no nearby text is discarded"), but a symbol with no legible tag cannot
form a tag-bearing register row — the only thing the scorer measures — so dropping it is correct and
removing it would only add tagless false positives.

**No detector code changed.** The deliverable here is the corrected recommendation: the safe-looking cap
raise is harmful; the real fix is a precision-improved detector verified live.

Raw evidence: circle-count probe run against `data/renders/*/pages/page-1.png` (job scratch).

## 2026-07-16 — Register vocabulary fix (Source type / Source subtype), scoped to the HONEST, data-derived part only. Deliberately NOT metric-moving and NOT overfit.

The register export emitted the wrong vocabulary in two columns: `Source type` was an English word
(`categoryToSourceType` mapped our coarse LLM category to `"Valve"`/`"Instrument"`/…), where the client
register uses a CODED set `F`/`V`/`Vi`/`Vs`; and `Source subtype` was a repeat of `row.category`, where
the register uses a controlled phrase taxonomy (`"Valve, ball"`, `"Transmitter, pressure indicator"`).

### Scope decision — checked with the operator before writing code

Two facts were established against the real ground truth (`Example P&ID output — Sent for AI 2.xlsx`,
103 rows) and drove a deliberately narrow scope:

1. **This fix cannot move the measured accuracy number.** `score_sweep.py` (the ground-truth scorer)
   scores TAGS ONLY (column 8). Every other register column — including these two — is unscored. So this
   is a correctness fix for the DELIVERED register, not a precision/recall mover, and is not presented as
   one.
2. **Most of the "missing" columns can only be filled by overfitting to one document.** In the GT,
   `Plant`=Gas Plant, `Process`=Compression, `Insulation`=No def, `Accessibility`=Yes, `Stream phase`=
   Gas/vapour are each a SINGLE constant across all 103 rows; `Progressive n°` is a global multi-drawing
   counter (already flagged un-reproducible). Hardcoding those to match would ace this one document and be
   wrong on the next. Per explicit instruction, they are left blank on purpose — not filled.

Only the genuinely data-derivable part was implemented.

### What changed — `server/lib/registerVocabulary.js` (new) + `pipeline.js` wiring

- `Source type` and `Source subtype` are now derived from the tag's FUNCTION CODE — the alphabetic group
  in a plant tag (`360.1.RB.467` → `RB`) — which was verified against the GT to DETERMINE both columns:
  `Source type` is a pure function of `Source subtype`, and the subtype follows the function code
  (`RB`→"Valve, ball", `PIT`→"Transmitter, pressure indicator", `PSV`→"Valve, relief, pressure safety",
  `PV`→"Valve, globe", …). Nothing is invented; the value comes from the tag we already extracted.
- **Two documented evidence tiers, so calibration confidence is visible not implied:** ISA (instrument
  codes PIT/TIT/PSV/PG/RO — universal ISA-5.1 convention, safe on any plant) and PLANT (valve codes
  RB/PV/RA/BDV — reverse-mapped from THIS register, with observed sample counts in the table comments;
  may not hold on another operator's drawings).
- **Unrecognized or code-less tags resolve to BLANK, never a guess.** Flanges and monoflanges carry
  numeric/absent tags with no function code (`360.1.209`) — they are identifiable only by SYMBOL, which
  this text path does not do, so they are correctly left blank rather than force-classified.
- Removed the now-dead `categoryToSourceType()`.

### Verification
- New `tests/registerVocabulary.test.js` (6 tests): first-alpha-segment extraction (not later spec/train
  codes), ISA + plant derivations against the register's exact phrases, and blank-for-unknown. Exact-string
  asserts. **Mutation-verified:** changing an RB subtype value fails 1/6; making unknown codes return a
  guess instead of blank fails 1/6; reverted = 6/6.
- Updated `tests/pipeline.test.js`: the two obsolete `sourceType === "Instrument"/"Unknown"` assertions
  now assert tag-derived codes and blank-for-code-less.
- Full suite **117/117** (was 111; +6). `npm run build` clean.

---

> ## ⚠️ ALL PRECISION FIGURES DATED BEFORE 2026-07-14 ARE UNVALIDATED AND SUPERSEDED
>
> This project had **no ground truth** until 2026-07-14. Every "precision" number reported in
> entries below that date came from the `scripts/precisionHarness.mjs` **proxy**, which defines
> a false positive as `empty OR malformed OR duplicate tag`. That proxy:
>
> - **cannot tell a correct tag from a confidently-wrong one.** A well-formed, plausible,
>   entirely invented tag (e.g. `360.1.PIT.341` at 92% confidence) scores as a **success**.
> - **has no recall term at all.** Components we never found were invisible to it.
>
> Measured on the first real ground truth, the proxy reported **0.942** precision on a document
> whose true precision was **0.366** — an overstatement of ~2.6x.
>
> **Do not quote any pre-2026-07-14 accuracy figure as evidence of real accuracy.** Treat them as
> measurements of tag *well-formedness*, which is what they actually are. Real precision/recall
> begins with the 2026-07-14 baseline entry below.

---

## 2026-07-15 — SECOND COLLAPSE MODE root-caused to mechanism (a): the LLM does not RETURN the unknown rows on a collapse — the gate does not kill them. And the collapse no longer reproduces on shipped (balloon-reverted) code: 0/10. Union recovery built explicitly into the review layer (it was already the de-facto behaviour) + measured.

Two-part task. Part 1: definitively answer whether vanishing `unknown`-category tags on a collapse are (a) never returned by the LLM or (b) returned then killed by the deterministic gate. Part 2: build a union/any-hit recovery strategy into the review layer and measure it. Both verified before recording.

### Part 1 — mechanism: it is (a). The LLM omits the rows; the gate is not the killer.

**The capped N=5 live sweep did NOT reproduce a collapse.** DOC-EXAMPLE, current working tree
(balloon reverted, Phase 0 + repair-ordering kept), single-run `/process` x5, 0 API retries:

| run | rows | `unknown` (register) | ai_results `unknown` (raw LLM) | validated `unknown` kept / rejected | TP | P | R |
|---|---|---|---|---|---|---|---|
| 1 | 63 | 37 | 57 | 38 / 7 | 30 | 0.484 | 0.349 |
| 2 | 89 | 38 | 56 | 39 / 5 | 36 | 0.424 | 0.419 |
| 3 | 59 | 41 | 69 | 42 / 15 | 32 | 0.542 | 0.372 |
| 4 | 73 | 40 | 63 | 41 / 10 | 34 | 0.479 | 0.395 |
| 5 | 67 | 44 | 61 | 45 / 4 | 31 | 0.470 | 0.360 |

**All five HEALTHY. Zero collapses.** Combined with the prior balloon-reverted N=5 (entry below, also
0/5), that is **0 collapses in 10 consecutive runs** on this code. Under the ~40% collapse rate seen
twice on OTHER code, P(0 in 10) ≈ 0.6¹⁰ ≈ 0.6%. The second collapse mode does **not** reproduce on the
shipped tree — it was tied to the reverted balloon fix's enlarged candidate set (152→174), upholding the
Phase 1.5 attribution.

Because no fresh collapse occurred, the (a)/(b) verdict rests on three lines of evidence, not one
freshly-caught collapse — stated honestly:

1. **Direct, prior:** the Phase-1.5 collapsed run (`p15_2`, balloon present) shows `unknown = 0` in the
   register, and the Phase-1.5 entry already recorded `modelRejectionNote = 0` on collapses — i.e. the
   free-text self-reject / hard-delete mechanism (the FIRST mode, Phase-0's target) was **silent** on the
   second mode. So the second mode is not a gate/self-reject kill.
2. **Gate-invariance (decisive):** `validation.js` — the deterministic gate — is **byte-identical**
   between the balloon tree (collapses) and the current tree (no collapses); the only toggling difference
   lived in `candidates.js` (balloon, now reverted to HEAD). A gate-caused collapse (b) **cannot** be
   toggled by reverting an unrelated candidate-generation change with the gate unchanged. Since reverting
   balloon eliminates the collapse, the loss originates **upstream of the gate** — in what the LLM
   returns — which is mechanism **(a)**.
3. **Healthy-run DB snapshots corroborate:** every healthy run, the LLM returns **56–69** `unknown` rows
   and the gate **keeps 38–45**, rejecting only **4–15** for legitimate deterministic reasons
   (`low_confidence`, `empty_tag`, `missing_ocr_evidence`). The gate is not a mass-killer of valid
   `unknown` rows, so it is not the agent that would zero the category on a collapse.

**Verdict: (a). On a collapse the LLM never emits the `unknown`-category rows; the deterministic gate is
not responsible.** Caveat, recorded rather than hidden: this is not backed by a freshly-caught collapse's
`ai_results`-vs-`validated` snapshot, because the cap of 5 produced none. Getting that direct capture
would need either reintroducing the balloon trigger (reverting a kept fix — not done) or many more runs
(the collapse is now rare). The three lines above are sufficient to call it (a); they are not a fourth,
direct observation.

**Bonus confirmation that Phase 0 works.** Runs 2 and 5 are the exact pre-Phase-0 collapse trigger:
the model wrote a free-text rejection note on **56/61** of its `unknown` rows with **36/44** contradictions
(confident + valid tag + self-rejected). Pre-Phase-0 those rows were hard-deleted and the run collapsed.
Now they are **kept** (`unknown` eligible 39/45) and both runs came out healthy. Phase 0 is doing its job
on live data.

### Part 2 — union recovery: it was ALREADY the review layer's behaviour; now made explicit, measured, and test-pinned.

**Finding, stated plainly:** the review layer already performs union/any-hit recovery. `compileReviewRuns`
admits **every** candidate validated in ≥1 run, bands it by agreement, and forces low-agreement rows to
`needs_attention` (which `isRegisterReviewItem` admits) — it does **not** exclude them. `isMajority` only
labels the trust band; it was never an exclusion filter. This is pinned by the pre-existing
`reviewAgreement.test.js` (a 1/3 survivor reaches the register). So the premise that the current strategy
is "majority-vote that silently excludes minority rows" did not match the code — minority rows were
already kept.

**What was added (honest, non-redundant):**
- A named, self-documenting strategy `RECOVERY.{UNION, MAJORITY}` on `compileReviewRuns(runs, {recovery})`.
  **Union is the default — behaviour is unchanged.** `majority` is selectable ALONGSIDE it (the manager's
  instruction: add union alongside, don't weaken majority) and is used to measure what union recovers.
- A reviewer-facing `recoveredByUnion` flag on every compiled row and on the API row — surfaces
  "recovered, k/N" as a lower-confidence signal, exactly the manager's ask (flag it, never silently drop).
- `summarizeAgreement.recovered` + a `review.recovered` payload total.
- 4 regression tests pinning the collapse-recovery contract (union recovers a 2/5 casualty carrying its
  2/5 count; strict-majority drops it; recovered count; union-is-default). **Mutation-verified:** flipping
  the default to majority fails 5/8, forcing `recoveredByUnion=false` fails 3/8; reverted = 8/8.
- Full suite **111/111** (was 107; +4).

**Measurement (N=5, DOC-EXAMPLE, the SAME sweep as Part 1 — all healthy, no collapse). Union computed by
`candidateId` (deterministic across runs: verified 81 shared ids between two independent runs), modal tag,
scored against ground truth (scorer self-validated 1.000/1.000 each run):**

| strategy | rows | TP | precision | recall |
|---|---|---|---|---|
| per-run (range) | 59–89 | 30–36 | 0.424–0.542 | 0.349–0.419 |
| **union (any-hit)** | 93 | 36 | **0.414** | **0.419** |
| strict-majority (≥3/5) | 66 | 32 | 0.492 | 0.372 |

- **Union vs majority: +0.047 recall, −0.078 precision.** The minority band union keeps but majority drops
  is **27 rows, of which only 8 are real GT tags** — so 19 are false positives.
- **Does union close the gap to the 0.651 OCR-alone ceiling? On this (healthy) sweep, no — it reaches only
  the best single run (0.419), closing 23% of the (ceiling − worst) gap.** With no collapse there is no
  large recall hole to fill; the residual gap to 0.651 is downstream OCR-yield loss (glyph corruption,
  balloon partials) that **no** run recovers, so union cannot either. Union recovers a tag SOME run found;
  it cannot invent one no run found.
- **The collapse-recovery guarantee (the real target) is STRUCTURAL, not measured here — because no
  collapse occurred to measure.** Union recall ≥ max single-run recall **always** (any-hit), so a collapsed
  run (R≈0.05–0.12) mixed with ≥1 healthy run (R≈0.4) yields union recall ≈ the healthy value: union fully
  masks a collapse as long as one run in the sweep is healthy. The measured union recall = best single run
  is consistent with this. With the collapse rate now low (0/10), P(≥1 healthy in N=3–5) is very high.

**Precision, checked not assumed (the manager said don't assume):** union does **not** "stay clean." The
"candidates can't be fabricated" property prevents HALLUCINATED tags, but OCR candidates that do not match
a real register tag (OCR noise, unrepairable glyph corruption, non-register text) are still false
positives — measured at **19 extra non-GT rows / −0.078 precision** vs majority. This is acceptable by
design: union rows are reviewer-invoked, flagged `recoveredByUnion` + `needs_attention`, and surfaced for
human adjudication — never silently trusted. Multi-run review stays reviewer-invoked and cost-acknowledged;
nothing here changes the default single-run path.

Raw data: `us_1..5.json`, `dbs_1..5.json` (per-run ai_results-vs-validated snapshots), `union_result.json`,
`union_analysis.py`, `dbsnap.cjs`, `union_sweep.sh` (job scratch). Code committed to the working tree;
nothing pushed.

## 2026-07-15 — Balloon fix REVERTED, repair-ordering fix KEPT and re-verified in isolation. Recall recovers 0.249 -> 0.430; the repair-ordering fix holds up as a small, real, mechanism-backed gain (but below single-sweep noise).

**Decision executed:** per the Phase 1.5 recommendation, the balloon reassembly fix was reverted and the
repair-ordering fix retained, then re-measured alone. The regression is gone and the repair-ordering fix
is confirmed as a keeper — small, in the right direction, and explained by its own mechanism.

### What changed in the tree
- **Reverted `server/lib/candidates.js` to HEAD** — the entire balloon subset-search is gone. `git diff`
  on that file is now empty. The balloon fix was the *only* change in that file, so the revert is total
  and touches nothing else.
- **Kept** the repair-ordering fix (`tagRepair.repairResult` + `pipeline.repairValidateAssemble`, gate
  now judges the repaired tag) and the Phase 0 self-rejection fix (`rowAssembly` advisory/authoritative
  split + contradiction guard, `storage` columns, `pipeline` telemetry). Both remain in the working tree.
- **Pruned the 4 DEFECT 2 (balloon) tests** from `tests/ocrYieldFixes.test.js` — they exercised the
  reverted code. All DEFECT 1 (repair-ordering) tests kept, including the mutation-proof ordering test
  that drives the real `repairValidateAssemble` path. Suite: **107/107 pass** (was 111; −4 balloon tests).

### Re-verification: N=5 live sweep, repair-ordering ONLY (balloon reverted), DOC-EXAMPLE, same protocol

Scorer re-validated on this run (self 1.000/1.000; drop-10 R=0.884; inject-10 P=0.896).

| run | rows | TP | precision | recall | F1 | repairs fired |
|---|---|---|---|---|---|---|
| 1 | 99 | 38 | 0.418 | 0.442 | 0.429 | 11 |
| 2 | 84 | 40 | 0.506 | 0.465 | 0.485 | 10 |
| 3 | 78 | 33 | 0.440 | 0.384 | 0.410 | 7 |
| 4 | 86 | 34 | 0.410 | 0.395 | 0.402 | 7 |
| 5 | 94 | 40 | 0.455 | 0.465 | 0.460 | 13 |

**Mean: P 0.446, R 0.430, F1 0.437, rows 88.2. All five runs HEALTHY — zero collapses.**

### The comparison the manager asked for

| | Phase 0 (self-rejection fix) | both Phase-1.5 fixes | **repair-ordering only** |
|---|---|---|---|
| recall (N=5 mean) | 0.395 | 0.249 | **0.430** (+0.035 vs Phase 0) |
| precision (N=5 mean) | 0.448 | 0.366 | **0.446** (flat) |
| collapses in the sweep | 2/5 | 2/5 | **0/5** |

Two things are clear and one is not:

1. **The balloon fix WAS the damage. Confirmed.** Reverting it undid the entire −0.146 recall regression:
   0.249 -> 0.430. The Phase 1.5 attribution (enlarged candidate set destabilising the LLM) is upheld.
2. **The repair-ordering fix holds up as a small, real gain — but the sweep alone cannot certify it.**
   Recall +0.035, precision flat. That +0.035 is the exact size the fix's *deterministic* mechanism
   predicts: it rescues the ~3 tags/run that were repaired-then-rejected for a defect they no longer had
   (~3/86 = 0.035). The repaired-tag audit confirms it — run 2 recovered `360.1.RB.569` and `.576`, two of
   the three named casualties, into the register. BUT +0.035 is **below this sweep's own recall noise
   floor** (spread 0.081, 2σ 0.077), so a single live N=5 sweep cannot call it statistically significant.
   Its realness rests on the mechanism (a post-LLM, grammar-gated transform that can only *add* the
   specific tags it recovers and cannot cut rows or invent FPs) and on the mutation-proof ordering test —
   not on this sweep's mean. A fixed-LLM-output A/B (repair-before-gate vs gate-before-repair on one
   captured output) would certify it noise-free if a hard number is ever needed. **Verdict: keep. It did
   not hurt, it is low-risk and unit-proven, and it points the right way.**
3. **The 0/5 clean sweep is almost certainly LUCK, not a cure.** Under the ~40% collapse rate seen twice
   before, P(0 collapses in 5) ≈ 0.6⁵ ≈ 8% — uncommon but not rare. The repair-ordering fix is a post-LLM
   tag transform; it has **no mechanism** by which it could stop the LLM from omitting `unknown`-category
   rows (the second collapse mode). Attributing the clean sweep to it would be exactly the false-cause
   trap this log keeps flagging. **It must not be recorded as fixing the collapse.** The second collapse
   mode is still the blocker and is still un-root-caused — that is the next task, deliberately not started.

Raw data: `run_1..5.json`, `sweep_score_ro.json`, `sweep_ro.sh` (job scratch). Nothing committed.

## 2026-07-14 — PHASE 1.5 IS A NET REGRESSION. Do not ship it. Recall 0.395 -> 0.249, precision 0.448 -> 0.366. Both deltas clear the noise floor.

**Result: NEGATIVE. Both fixes are correct in isolation and make the end-to-end pipeline WORSE.**
Recorded in full rather than quietly reverted, because the negative result IS the finding.

### What was built (mechanisms confirmed by evidence first, both unit-verified and mutation-tested)

**Fix 1 — repair ordering. Mechanism CONFIRMED.** `validateExtractionResult` ran at `pipeline.js:186` on
the RAW tag; `repairTag` only ran later inside `assembleValidatedRow` (`:194`). Three real tags
(`360.1.RB.576/.453/.569`) were found stored with the CORRECT repaired tag AND
`rejected_reason=invalid_tag_pattern` — repaired, then killed for a defect they no longer had. Fixed by
extracting `repairValidateAssemble()` (repair -> gate -> assemble) and calling it from the loop.

**Fix 2 — balloon reassembly. Mechanism CONFIRMED.** Instrument tags are 3-line stacked balloons
(`360.1` / `TIT` / `052`). `stackedTagCandidates` compacted EVERY box in a 90x95px window; on the real
drawing that window holds 14 boxes (tile duplicates + junk like `J0Z=17`), yielding
`'052052J0Z=17360.1TIT'`, failing `isAllowedTag`, emitting NO candidate. Fixed with a subset search.

### Three bugs found in my own work, each by a DIFFERENT check — every check earned its keep

1. **Static review** caught a dedupe keyed on text alone. `052` appears TWICE near the balloon (the TI
   indicator above; the balloon's own serial below), so text-only dedupe deleted the very line the tag
   needed. Fixed: dedupe on text AND position.
2. **Mutation testing** caught a VACUOUS test. Reverting the pipeline's repair ordering failed ZERO
   tests — the Defect-1 tests called `repairResult` directly, proving the logic but never the ORDER.
   Fixed by extracting `repairValidateAssemble()` so the test drives the real code path. Both mutations
   now fail correctly, and revert green.
3. **The live sweep** caught INVENTED TAGS. The subset search accepted any subset satisfying
   `isAllowedTag`, so it glued a balloon's prefix+code onto a DN label parked beside it — producing
   `360.1.TIT.50` and `360.1.TIT.100`: well-formed and entirely fabricated. Exactly the failure
   `tagRepair.js` exists to prevent, reintroduced in a different place. Fixed by requiring GEOMETRY
   before grammar (a balloon is centred and stacked: x within 30px, y step <=45px; a DN label sits
   ~100px off-axis).

Tests: **111/111 pass.** Both mutations verified. The balloon fix demonstrably works — the pipeline now
emits `360.1.TIT.052`, a real ground-truth tag it could never produce before.

### And yet the end-to-end result is WORSE

N=5 sweep, same document, same protocol (0 API retries):

| run | rows | TP | precision | recall | `unknown` rows |
|---|---|---|---|---|---|
| 1 | 68 | 33 | 0.485 | 0.384 | 36 |
| 2 | 52 | **9** | **0.184** | **0.105** | **0** |
| 3 | 46 | 23 | 0.511 | 0.267 | 22 |
| 4 | 69 | 32 | 0.464 | 0.372 | 36 |
| 5 | 55 | **10** | **0.185** | **0.116** | **4** |

| | Phase 0 | Phase 1.5 | delta | noise floor | verdict |
|---|---|---|---|---|---|
| rows | 82 | 58.0 | **-24.0** | | |
| precision | 0.448 | 0.366 | **-0.082** | ±0.051 | **REAL regression** |
| recall | 0.395 | **0.249** | **-0.146** | ±0.035 | **REAL regression** |

Both deltas clear the Phase 0 noise floor, so this is not variance. Fraction of the recall gap to the
OCR ceiling (0.651) closed: **-57%** — we moved AWAY from the ceiling.

### Attribution (inference, NOT proven — an isolating run is needed)

The balloon fix raised candidates **152 -> 174**. On the bad runs the `unknown` category collapses to ~0,
and `unknown` is where 26 of 32 true positives live. The repair-ordering fix cannot *reduce* row count —
it only prevents rejections — so it cannot explain a 24-row drop. Evidence points at the enlarged
candidate set destabilising the LLM's output, but the two fixes were NOT isolated in separate runs, so
this remains inference, not a finding.

### The bigger, independent finding: PHASE 0 DID NOT FULLY FIX THE COLLAPSE

Runs 2 and 5 collapsed with a `modelRejectionNote` count of **ZERO** — so this is **not** the hard-delete
mechanism Phase 0 fixed. The LLM simply does not emit `unknown`-category rows on some runs. This is a
**second, distinct collapse mode**. Phase 0's clean 5/5 sweep never sampled it, exactly as the caveat
recorded at the time warned (that sweep never triggered the failure condition; the fix was proven
structurally, not statistically). **The pipeline is still bimodally unstable.**

### Recommendation (NOT applied — awaiting decision)

1. **Do not ship Phase 1.5 as-is.** Nothing is committed; the regression exists only in the working tree.
2. **Revert the balloon fix (`candidates.js`), keep the repair-ordering fix**, then re-verify with N=5.
   The ordering fix is low-risk, unit-proven, and cannot reduce row count.
3. **The real blocker is the second collapse mode**, not OCR yield. Chasing recall while a run has a
   ~40% chance of dropping the `unknown` category is measuring noise — the same trap as before Phase 0.

## 2026-07-14 — OCR AUDIT vs ground truth. OCR is NOT the bottleneck. 34% of the register is not printed on the drawing at all. (Diagnosis only — no code changed.)

**Headline:** OCR sees **56 of 86** tagged ground-truth components (65.1%). But **19 of the 30 it misses
have no text on the drawing to read** — so OCR's real hit-rate on text that actually exists is
**56/67 = 83.6%**. The bottleneck is downstream, not here.

**METHODOLOGICAL CORRECTION — the first version of this audit was wrong.** It required a tag to appear
in ONE OCR box and reported a 57.0% ceiling. Two errors, both caught by inspecting the drawing instead
of trusting the numbers:

1. **Instrument tags are drawn as stacked balloons.** `360.1.TIT.052` is printed as *three lines inside
   a circle* — `360.1` / `TIT` / `052` — which OCR correctly emits as three separate boxes. The
   single-box matcher called these "absent" when every character had in fact been read. Confirmed
   visually on the page render. Re-run with balloon-aware spatial matching (parts co-located within
   ~110px), completeness rises 57.0% -> 65.1%.
2. **A fuzzy rule was mis-matching.** Ground-truth flange `360.1.211` was being "matched" to OCR text
   `360.1.PIT.211` — a different component. Removed.

**THE STRUCTURAL FINDING: a third of the register is not on the drawing.**

| | rows | can OCR ever read it? |
|---|---|---|
| Tagged, text printed on drawing | 67 | yes |
| **Tagged, but the number is NOT printed anywhere** | **19** | **no — 0 occurrences in 804 OCR boxes** |
| `Tag = N/A` (13 flanges, 3 monoflanges) | 16 | no — no tag by definition |
| **Total unreachable by any text extraction** | **35 / 103 (34%)** | |

The 19 are all flange-style numeric tags (`360.1.209 … .227`). Verified two ways: zero occurrences of
those serials anywhere in the raw OCR output, and visual inspection of the page — the flange symbols on
the pipe carry **no tag text**, only a DN (`50`, `100x50`). **These numbers are assigned by the human
engineer, not read off the drawing.** They are a sequential register convention (note the ground truth's
own `Progressive n°` runs 1223-1325 as a *global* counter across drawings).

**This is not an OCR defect and must never be scored as one.** Recovering flanges is a symbol-detection
+ numbering problem (Phase 2), not a text problem. No OCR improvement can ever touch these 35 rows.

**OCR precision on what it does find (56 tags):**

| read quality | count | |
|---|---|---|
| clean (exact single-box, or correctly reassembled balloon) | 43 | 76.8% |
| corrupted | 13 | 23.2% |

Corruption is overwhelmingly **glyph confusion** (12 of 13) — `RB`->`R8`, `TIT`->`T1T`, i.e. letters read
as visually-similar digits. One DN-fusion (`360.1.RB.586` -> `360.1.RB.58620`). No truncation or
duplication class survived scrutiny.

**THE CEILINGS (the point of this audit):**

| ceiling | value |
|---|---|
| Max recall vs the 86 tagged rows, from OCR alone | **0.651** |
| Max recall vs all 103 rows, from OCR alone | **0.544** |
| Current measured pipeline recall (post-Phase-0, N=5 mean) | 0.395 |
| **Recall being lost DOWNSTREAM of OCR** | **0.256** |

OCR is not the constraint. It captures 0.651 and the pipeline delivers 0.395 — **we throw away nearly
40% of what OCR already found.**

**WHERE IT IS THROWN AWAY — yield from OCR read to register row (best post-fix run):**

| how OCR read the tag | OCR found | pipeline kept | yield |
|---|---|---|---|
| exact, single box | 30 | 27 | **90%** |
| balloon_split (3-box stacked tag) | 8 | 4 | **50%** |
| balloon_partial | 5 | 1 | **20%** |
| corrupted_glyph (`R8` for `RB`) | 12 | 2 | **17%** |
| corrupted_fusion | 1 | 1 | 100% |
| **TOTAL** | **56** | **35** | **62%** |

Two concrete downstream defects, for the next phases — **not fixed here:**
- **Stacked balloon tags are not being reassembled.** When OCR correctly reads `360.1` / `TIT` / `052` as
  three boxes, candidate generation converts it to a register row only 20-50% of the time. Instrument
  tags on these drawings are ALWAYS balloons, so this is systematic.
- **Glyph-corrupted tags die before `tagRepair` can help them (17% yield).** Suspected ordering problem:
  the deterministic gate (`validation.js`, `invalid_tag_pattern`) judges the RAW tag and can reject it,
  while `repairTag` runs later in `assembleValidatedRow`. If so, the repair added earlier today is being
  bypassed for exactly the class it was built for. **Not yet confirmed — investigate before fixing.**

**Caveat on precision:** 11 tags are classed absent as `parts_not_colocated` (the serial is printed
somewhere but not adjacent to its prefix/code). Some of these may be spatial-matching artifacts rather
than true OCR misses. Treated as misses here, which makes the 65.1% completeness figure a LOWER bound.

Raw data: `ocr_audit2.json` (job scratch). 804 OCR boxes, document DOC-EXAMPLE.

## 2026-07-14 — ROOT CAUSE FOUND: the model's free-text `rejectedReason` is an ungated silent kill-switch. It destroys up to 28 REAL register rows per run. (Diagnosis only — no fix applied.)

**No code changed.** Diagnosis of the bimodal collapse found in the N=5 sweep (entry below).

**The mechanism.** `validationSchema` gives the LLM a free-text `rejectedReason` field.
`assembleValidatedRow` (`stages/rowAssembly.js`) concatenates the model's string with the
deterministic gate's: `rejectedReason: [aiResult.rejectedReason, validation.rejectedReason].filter(Boolean).join(", ")`.
`isRegisterReviewItem` (`pipeline.js:441`) then drops **any** row whose `rejectedReason` is non-empty:

```js
if (row.rejectedReason) return false;   // <-- no distinction between WHO rejected it, or WHY
```

So **anything the model writes into that field silently deletes the row from the register** — no
confidence check, no tag check, no log, no reviewer visibility. The model uses the field
non-deterministically, and that is the entire bimodal collapse.

**Evidence — same document, same 152 candidates, healthy run (75 rows) vs collapsed run (29 rows).**
124 candidates present in both. 47 flipped from accepted to rejected. Splitting them by *who* did the
rejecting:

| mechanism | count |
|---|---|
| **A — model self-rejected via free-text `rejectedReason`** | **36** |
| B — model genuinely changed its verdict (empty tag / low confidence) | 11 |

Of the 36 model self-rejections:
- **17 are byte-identical to the healthy run** — same category, same tag, same confidence. The *only*
  difference between keeping and deleting the row is the presence of a prose string.
- **33 were rejected while the model rated them ≥85% confident AND gave a valid tag.**
- **28 are REAL components in the ground-truth register.**
- **All 36 are category `unknown`** — which is precisely where 26 of 32 true positives live.

The model's own output is self-contradictory. Verbatim, from the collapsed run:

```
tag 360.1.RB.585   confidence 95   category unknown   -> "No readable register item type is visible."
tag 360.1.RB.447   confidence 96   category unknown   -> "No readable register item type is visible."
tag 360.1.RB.575   confidence 95   category unknown   -> "No readable register item type is visible."
```

It reads the tag perfectly, rates itself 95% confident, and then writes a sentence that deletes the row.
The complaint is about **type legibility** ("I can't tell what KIND of item this is"), not about register
membership ("this is not a register item") — but the pipeline cannot tell those apart and treats both as
a hard delete. On these drawings type-illegibility is *normal*: the ground-truth register itself contains
16 rows a human recorded with `Tag = N/A`, i.e. humans log components they cannot fully identify. The
model is being punished for the same honesty.

**Suspects (b) and (c) are both eliminated, with evidence:**
- **(c) retry/backoff returning partial results — DEAD.** `validateCandidatesWithOpenAI`
  (`openaiValidation.js:26`) is a single `fetch`, no retry, no batching. The retry loop (line 249) and
  batch-splitting (135-142) belong to the NVIDIA path, which is not in use. No code path can return a
  partial set. Confirmed empirically: worst `candidate_validation_undercount` ever logged was **2** of 152.
- **(b) marginal candidates on the confidence threshold — DEAD.** The gate is `confidence < 65`
  (`validation.js:56`). On a healthy run accepted rows bottom out at **75** (`unknown` at **82**, median 95)
  and rejected rows cluster at **50-59**. The **60-74 band is completely empty**. The threshold sits in a
  dead zone; no confidence wobble can sweep candidates across it. Moving that number would achieve nothing.

**Proposed fix (NOT implemented — awaiting decision):**
1. **Stop treating a model-authored `rejectedReason` as a hard delete.** Keep the two fields separate:
   the deterministic gate's reason is authoritative and may remove a row; the model's string is advisory.
2. **Route model self-rejections to `needs_attention`, not deletion** — the reviewer sees the row and the
   model's doubt, instead of the row vanishing silently.
3. **Add a contradiction guard:** a row with confidence >= 85, a grammar-valid tag, AND a model
   self-rejection is internally inconsistent and must never be dropped silently.
4. **Longer term:** make `rejectedReason` an enum, not free text, so "type not legible" cannot be
   conflated with "not a register item"; and fix the prompt so `unknown` category + readable tag is
   understood to be a legitimate register row.

**Expected effect (to be verified, not assumed):** recovers up to 28 true positives on a collapsed run and
should eliminate the bimodality outright. This must be re-measured with a fresh N=5 sweep before any
accuracy claim is made — the whole point of this entry is that we currently cannot trust a single run.

## 2026-07-14 — NOISE-FLOOR SWEEP (N=5) FOUND A BIMODAL FAILURE, NOT NOISE. Single-run accuracy measurement is currently WORTHLESS.

**No code changed.** This is a measurement + diagnosis entry.

**Goal:** run the current (both-fixes) pipeline N=5 times against the same ground-truth document
(DOC-EXAMPLE) to establish the run-to-run noise floor — i.e. the minimum effect size a future fix
must clear to be believable. (Note: the review-mode default is `REVIEW_MODE_RUNS = 3`, not 5; N=5 was
chosen here for a tighter spread estimate, not to match an existing default.)

**Result — the runs are BIMODAL, not scattered:**

| run | rows | TP | precision | recall | `unknown` rows |
|---|---|---|---|---|---|
| 1 | 74 | 34 | 0.472 | 0.395 | 35 |
| 2 | **28** | **4** | **0.143** | **0.047** | **0** |
| 3 | 79 | 34 | 0.447 | 0.395 | 37 |
| 4 | **24** | **6** | **0.250** | **0.070** | **0** |
| 5 | 66 | 31 | 0.484 | 0.360 | 35 |

Three healthy runs (P 0.447–0.484, R 0.360–0.395) and two collapsed runs (P 0.143–0.250,
R 0.047–0.070). Smooth model variance does not produce two populations. **This is an intermittent
failure, and reporting its spread as a "noise floor" would launder a bug into a statistic.**

**What it is NOT:**
- Not candidate instability. Candidate generation produced **exactly 152 candidates in all 5 runs** —
  deterministic, as documented.
- Not model output truncation. The LLM returned a verdict for essentially every candidate every time
  (`openai_response`: 152/152 on run 5; the worst `candidate_validation_undercount` ever logged was
  **2**). The existing undercount warning is a red herring here.

**What it IS:** the loss is at the **validation/rejection** stage. The model returns a verdict on all
152 candidates but, on a bad run, *rejects* most of them. The tell is that the `unknown` category goes
to **exactly zero** on the collapsed runs (35–37 on healthy runs) — and `unknown` is where **26 of 32
true positives live** (see the membership-filter entry below). So a bad run does not degrade the
register; it deletes the part of it that contains most of the real components. `instrument` and
`valve` counts drop too (28→20, 11→5) rather than absorbing the missing rows, so the model is not
relabelling — it is rejecting.

**Consequences, stated plainly:**
1. **Any single-run accuracy number on this pipeline is meaningless.** Taken naively, the observed
   spread is precision ±0.342 / recall ±0.349 — roughly **8x larger** than either of the fixes shipped
   earlier today (+0.040, +0.039). End-to-end, a single live run cannot distinguish a real fix from a
   coin flip.
2. **The controlled A/B from the earlier entry still stands, and is still the right way to measure.**
   Both fixes are deterministic post-LLM transforms and were scored against a FIXED LLM output, so
   their effect on a given output is exactly as reported. What is now known is that the *LLM output
   itself* is unstable, so those gains are not observable in a single end-to-end run.
3. **The measured "0.366 → 0.444" baseline is one sample from the healthy mode.** The three healthy
   runs here (0.447–0.484) are consistent with it. It is not invalidated — but it is a sample, not a
   constant.

**This reorders the roadmap.** Neither the vocabulary/schema work nor the valve/flange recall work can
be *measured* while a run has a ~40% chance of silently discarding most of the register. Fixing the
validation-stage instability is now the blocking prerequisite for everything else. Suspects, in order,
not yet investigated: (a) the LLM is over-rejecting under some prompt/context condition; (b) the
`unknown`-category candidates are the marginal ones and sit right on a confidence/validation
threshold; (c) a retry/backoff path silently returns partial results. **Do not chase recall until a
repeated run reproduces the same register.**

Raw sweep data: `run_1..5.json` + `sweep_score.json` (job scratch). Scorer self-validates on every
invocation (self-score 1.000/1.000; drop-10 → R=0.884; inject-10 → P=0.896).

## 2026-07-14 — Fix 1 (register membership) + Fix 2 (OCR tag repair): precision 0.366 → 0.444, recall 0.349 → 0.372, measured against real ground truth

**Both fixes moved the real number.** First time in this project that a change has been validated
against ground truth rather than a proxy.

**Controlled A/B.** Both fixes are deterministic post-LLM transforms, so they were scored against the
**identical** baseline LLM output — isolating the fix effect from run-to-run model variance:

| Stage | rows | TP | Precision | Recall | F1 |
|---|---|---|---|---|---|
| Baseline (no fixes) | 86 | 30 | 0.366 | 0.349 | 0.357 |
| + register membership filter | 77 | 30 | **0.405** (+0.040) | 0.349 (**+0.000**) | 0.375 |
| + OCR tag repair | 77 | 32 | **0.444** (+0.039) | **0.372** (+0.023) | 0.405 |
| **Combined** | **77** | **32** | **0.366 → 0.444** | **0.349 → 0.372** | 0.357 → 0.405 |

The membership filter did **exactly** what it was predicted to do: +0.040 precision, **zero** recall
change. That was the point of choosing it first — a clean test that a real fix moves a real number.

**Fix 1 — register membership (`server/lib/registerMembership.js`, new).**
`isRegisterReviewItem()` (`pipeline.js:439`) only ever asked whether a row's review *status* let it
through. Nothing asked whether the row was a register row **at all**, so note labels (`NOTE9`,
`NOTE10`, `NOTE11`, `NOTE4`), a title-block fragment (`SCALE | REV. | REV.`), a drawing reference
(`OC-00318`), a drawing number (`A51300`) and an equipment item were emitted as components — 9 of 86
rows, every one a false positive. The rule comes from the ground-truth register: all 103 rows are
Source type `F`/`V`/`Vi`/`Vs`, i.e. inline piping components. Equipment is a *column*
(`Reference equipment`), never a row. Now gated in `isRegisterReviewItem`, so it applies to both
`/process` and the multi-run review flow.

**The trap that was avoided, and is now pinned by a test:** 26 of 32 true positives were classified
`unknown` — the category classifier is miscalibrated and routes real valves there. Excluding `unknown`
looks like an obvious precision win and would have **destroyed recall (0.349 → 0.070, measured)**.
`registerMembership.js` carries a DO-NOT-ADD comment and `tests/registerMembership.test.js` fails if
anyone tries.

**Fix 2 — OCR tag repair (`server/lib/tagRepair.js`, new).**
Four repeatable OCR corruption classes: a DN fused to the front (`20.360.1.PG.051`), a DN fused to the
serial (`360.1.RB.58620` = tag `.586` + DN `20`), glyph confusion in the function code
(`R8`→`RB`, `T1T`→`TIT`), and a duplicated system prefix (`360.1.60.1.TIT.052`). Applied in
`assembleValidatedRow` — **before** duplicate-merge, or the corrupt and clean spellings survive as two
rows.

**The honesty rule, enforced in code:** a repair is accepted **only** because the result matches the
plant tag *grammar* — never because it matches a known tag. `tagRepair.js` has no access to the
register and must never be given one; snapping OCR noise to the nearest answer-key entry would
manufacture true positives and make every downstream number meaningless. Unrepairable strings are
returned **unchanged**, never guessed at. An unrepaired wrong tag is a visible false positive; an
invented one is a false positive disguised as a success.

**6 repairs fired, 4 hit a real register tag, 2 did not** (`360.1.RS.053`, `360.1.PII.241` — both
grammar-valid but not real components). Reported honestly: the repair is a net win, not a clean sweep.
Note the earlier "17 corrupted-but-real tags" figure was a *fuzzy-similarity estimate*; only 6 are
actually repairable by principled rules. The other 11 are invented tags, not corrupted ones.

Repaired tags carry `tagRepaired` / `tagCorrection` through to the UI row (`mapReviewItemToLegacyRow`),
so a reviewer can always see that the tag on screen is not literally what OCR read. A silently
rewritten identifier is indistinguishable from a hallucinated one.

**Tests:** 93 pass, 0 fail (was 84; +9 new). No regressions.

**NEW FINDING — the pipeline is not deterministic across runs.** A fresh live re-run of the same
document with the same fixes produced **91 rows (P=0.379, R=0.384)** vs the controlled A/B's 77 rows —
the LLM returned 43 instrument candidates instead of 32 on identical input. The A/B above is the
trustworthy comparison because it holds the model output fixed. This run-to-run variance is large
enough to swamp a small fix, and **any future single-run measurement must be treated as noisy**. It
also means the numbers in this entry are one sample, not a stable estimate.

**Still open — the next two priorities, deliberately NOT started (per instruction, to keep each fix
independently measurable):**
1. **Vocabulary/schema.** `categoryToSourceType()` (`pipeline.js:390`) emits `Equipment`/`Instrument`/
   `Valve` where the register uses codes `F`/`V`/`Vi`/`Vs` — that column is wrong on **every** row.
   `sourceSubtype` echoes the category instead of the controlled phrase taxonomy (`"Valve, ball"`).
   Six columns (`progressiveNumber`, `dnMm`, `insulation`, `accessibility`, `streamPhase`, `streamCode`)
   are hardcoded to `""` but populated on all 103 GT rows — three from near-constant vocabularies
   (`Insulation="No def"`, `Accessibility="Yes"`, `Stream phase="Gas/vapour"` on 103/103), which look
   close to free.
2. **Valve/flange detection gap.** 56 false negatives remain, led by 20 ball valves and 13 flanges.
   This is the recall ceiling and the biggest single number on the board. Note 16 GT rows are untagged
   (`Tag = N/A`) and are unmatchable by tag **by construction**, capping tag-based recall at
   **86/103 = 0.835** no matter how good the extractor gets.

## 2026-07-14 — FIRST REAL PRECISION/RECALL MEASUREMENT (ground truth received). Path B: P=0.366, R=0.349. The harness proxy was reporting 0.942.

**No source code was changed.** This entry records a measurement and the data/library additions it required.

**Context:** The manager supplied a matched ground-truth pair in `P&ID data extraction/Context/` (added 2026-07-13):
- `Example P&ID - Sent for AI Redacted 1.pdf` — a real P&ID, System 360 "Seal Gas Super Heaters", drawing `DOC-EXAMPLE`
- `Example P&ID output  - Sent for AI 2.xlsx` — the human-completed register for that drawing, 103 rows, using exactly the 14 `Output_Template.xlsx` columns

This is **not** one of the 8 test documents (they are `DOC-01062–01067`, `DOC-0446`, `DOC-G60`; note the different plant code `PLANT-A` vs `PLANT-B`). It is a 9th document that arrives *with* its answer key — the first true ground truth this project has ever had.

**What was done:**
- Uploaded the example PDF via the real `POST /api/documents/upload` → `document-library/P&ID Files/`, doc id `doc-1784027324373-w7og0evs`. This adds a file to the document library and rows to `data/extractiq.sqlite`.
- Ran the **live shipped path (Path B)** via `POST /api/documents/:id/process` with an empty body — i.e. the exact default a user gets: OpenAI live, `gpt-5.4-mini`, 1 validation run. Runtime 3m30s. Produced 152 candidates → 130 validated → **86 final register rows**.
- Path B was chosen over Path A deliberately: Path A has a silent demo-fallback that fabricates rows when no key resolves (see 2026-07-11 entry, "Diagnosis"), so scoring it first risks producing a fictional number. Server reported `Mode: OpenAI live`, confirming no fallback.

**Results — real precision and recall, tag-normalized match (uppercase, strip non-alphanumerics):**

| Metric | Value | |
|---|---|---|
| **Precision** | **0.366** | 30 / 82 unique tags we emitted |
| **Recall** (vs 86 tagged GT rows) | **0.349** | 30 / 86 |
| **Recall** (vs all 103 GT rows) | **0.291** | 30 / 103 |
| F1 (tagged) | 0.357 | |
| — | | |
| *Old harness proxy on this same doc* | *0.942* | *81/86; FP = empty\|malformed\|duplicate* |

**The proxy was overstating precision by ~2.6x.** Its false-positive definition (`empty OR malformed OR duplicate tag`) scores a confidently-wrong-but-well-formed tag as *correct*. Path B emitted `360.1.PIT.341`, `360.1.PIT.211`, `360.1.PIT.141` etc. at 90+ confidence — well-formed, plausible, and absent from the register. The proxy counted every one as a success. It also has **no recall term at all**, so the ~65% of the register we never found was invisible to it. Every "precision" figure quoted in this project before today should be treated as unvalidated.

**Scorer was validated before the numbers were trusted** (per the standing "distrust clean results" rule): scoring GT against itself returns exactly 1.000/1.000; dropping 10 tags returns exactly the predicted R=0.884; injecting 10 junk tags returns exactly the predicted P=0.896.

**Error structure (this is where the fixes are):**
- **52 false positives.** 17 are OCR corruptions of a real tag (`360.1.RB.58620` = tag `.586` fused with DN `20`; `25.FL.360.1.R8.577` = `RB`→`R8`; `360.1.60.1.TIT.052` = duplicated prefix). The rest are non-components the register never includes: note labels (`NOTE9`, `NOTE10`, `NOTE11`), a title-block fragment (`SCALE | REV. | REV.`), and invented instrument tags.
- **56 false negatives**, led by 20 ball valves and 13 flanges.
- **16 GT rows are untagged (`Tag = N/A`)** — 13 flanges, 3 monoflanges. These are **unmatchable by tag by construction** and cap tag-based recall at 86/103 = 0.835 no matter how good the extractor gets. Any honest future metric must state this ceiling.

**Known defects in the ground truth itself** (identified before scoring so they could not cause false failures): row 101 has a typo, `"Tranmistter, temperature indicator"`; tag `360.1.RB.467` appears twice (rows 50 and 102). `Progressive n°` runs 1223→1325 contiguously, i.e. it is a *global* counter across a multi-drawing register — it cannot be reproduced from a single document in isolation and must be excluded from scoring.

**Also confirmed (not fixed, per instruction):** the output vocabulary is wrong. The register's `Source type` is a coded set — `F`/`V`/`Vi`/`Vs` (flange / valve / valve-instrument / valve-safety) — but `categoryToSourceType()` (`server/lib/pipeline.js:390`) emits the words `Equipment`/`Instrument`/`Valve`/…, so that column is wrong on every row we produce. `sourceSubtype` is set to `row.category` (`pipeline.js:347`), a repeat of the type, where the register uses a controlled phrase taxonomy (`"Valve, ball"`, `"Transmitter, pressure indicator"`). Six columns — `progressiveNumber`, `dnMm`, `insulation`, `accessibility`, `streamPhase`, `streamCode` — are hardcoded to `""` (`pipeline.js:346-353`) but are populated on all 103 GT rows, several from near-constant vocabularies (`Insulation="No def"`, `Accessibility="Yes"`, `Stream phase="Gas/vapour"` on 103/103). None of this vocabulary appears in `Prompt.docx`; it was unknowable before this file arrived.

**Deliberately NOT done:** no vocabulary/schema fixes, per explicit instruction to bank the baseline first so a real fix can be shown to move a real number.

---

## 2026-07-13 — Three bug fixes (duplicate merge, malformed tags, demo fallback) + the scorer, and a full 23-run extraction pass over all 8 P&IDs

All fixes verified with real before/after evidence and mutation-tested. Full suite **75 pass / 0 fail**; `npm run build` clean.

---

### FIX 1 — Duplicate merge: the containment rule existed but was INERT. **Severity: HIGH (precision + measurement validity).**

The brief said the `IoU >= 0.45` floor was the problem. That was not the whole story: a containment alternative (`IoU >= 0.45 OR containment >= 0.5`) had **already been shipped for this exact class** and logged as "fix #3". Measured against the real register, **it never fired on a single real pair.**

**BEFORE — the two genuine duplicate pairs in the 01067 register (bboxes taken from the DB, not invented):**

| Real pair | Boxes | IoU | Containment | Merged? |
|---|---|---|---|---|
| `50.0.AB.037` [annotation] | 394×51 **text strip** vs 245×144 **block** | 0.170 | 0.401 | **NO** |
| `007102.230.0.VF.012.1506.AS1.N` [valve] | 293×114 vs 256×174 | 0.130 | 0.268 | **NO** |

Both sat *below the 0.5 containment floor*, so the fix meant to catch them was dead code. **AFTER: both merge (2/2), and both must-not-merge cases still stay separate.**

**Root cause, and why the threshold was not merely "tuned lower":** the discriminator is **overlap, not the amount of overlap**. In a P&ID a tag is a unique element identifier, so the same tag+category in boxes that *intersect* is one element detected twice (a wide OCR text strip plus a squarer symbol box). The one case that must never merge — a line label legitimately repeated along a pipe run — has containment **exactly 0.0**, because those boxes do not intersect at all. Floor set to `MIN_SAME_TAG_CONTAINMENT = 0.15`: high enough that boxes grazing by a pixel do not collapse, low enough to separate "overlapping" from "disjoint", which is the real distinction.

**Why this stayed invisible for a whole cycle — the scorer was measuring something else** (DEBUG_MAP row 4). `precisionHarness.mjs` counted **any** repeated `tag|category` as a duplicate FP, with **zero geometry**, while the merge code required spatial overlap. The damage ran both ways: it *penalised* rows the code deliberately keeps (repeated line labels), and it *masked* this bug — flagging same-tag rows regardless of geometry, it was structurally incapable of revealing that the containment floor never fired. It reported "duplicates are 83% of FPs" while being unable to say why. **Fixed structurally:** the harness now imports `isDuplicateDetection` from `duplicateMerge.js`. One definition, one source of truth; they can no longer drift.

---

### FIX 2 — Malformed run-together OCR tags. **Severity: MEDIUM (precision).**

`420.0.RB.013420.0.RB.014` (two tags fused by OCR) passed `isAllowedTag` after the 2026-07-11 regex widening. Caught **structurally**, without narrowing `TAG_PATTERNS` — narrowing it would throw away the ~52 real high-confidence Client tags the widening recovered, the cleanest recall win found so far.

**TWO WRONG ATTEMPTS, both caught before shipping, both recorded in the code so they are not retried:**

1. *"A real tag has exactly one letter-code group, so two `.XX.` groups means two tags."* **Wrong.** `007102.190.0.PM.009.450(18).DNV.P` is a **real** Client line tag in which `.DNV.` is a *pipe-spec code*, not a second tag. It only looked safe because the other spec codes in the sample (`.AS1.`, `.FD1.`) happen to contain a digit. This would have silently re-broken the 52-tag recall win.
2. *"Reject any 6-character substring occurring twice."* **Too blunt.** `007102.150.0.PM.002.1506` is a genuine tag in which `02.150` appears twice **by coincidence** (`0071|02.150|` and `0|02.150|6`). **The existing test suite caught this one** — `tests/candidates.test.js` went red.

**The rule that survived:** *(a)* the **same** letter-code group repeated (`.RB.` twice = one stem stamped twice), or *(b)* a digit run longer than 6 (real Client segments cap at `007102`; `230.0.RB.252007102...` fuses into `252007102` = 9 digits).

**BEFORE / AFTER over all 338 distinct stored tags — exactly ONE verdict changes:**

| Tag | Before | After |
|---|---|---|
| `420.0.RB.013420.0.RB.014` | accepted | **rejected** ✅ |
| `007102.150.0.PM.002.1506` | accepted | accepted (real) |
| `007102.190.0.PM.009.450.DNV.P` | accepted | accepted (real) |
| `007102.550.0.PB.001.A/B`, `.../002`, `...1"`, `...AS1.N` | accepted | accepted (real) |

**Zero real tags broken. `TAG_PATTERNS` untouched.**

---

### FIX 3 — Demo fallback served fabricated rows on HTTP 200. **Severity: CRITICAL (data integrity).**

**BEFORE** (`OPENAI_API_KEY` genuinely absent — note `dotenv/config` loads `.env`, so reproducing this requires removing the key via `DOTENV_CONFIG_PATH`, not just the shell env):

```
POST /api/extract  ->  HTTP 200
  mode: "Demo fallback"
  FABRICATED ROWS SERVED ON SUCCESS: 2
     tag='420.0.RB.004'  conf=72  evidence="Visible note references FUEL GAS PRE-HEATER DRAIN…"
     tag=''              conf=61  evidence="Example line pattern: 6 in - PG - 117 - GE - 2."
```

Those rows carry a **real-looking Client tag and convincing evidence text**. Once in the register they are indistinguishable from genuine extractions and can be reviewed, approved and exported as engineering data. Fabricated data on a **success** status is the worst failure mode this system has: it does not look like a failure.

**AFTER:**

```
POST /api/extract  ->  HTTP 503
  code: "OPENAI_KEY_MISSING"   error: "Extraction is not configured."
  rows served: 0
Startup banner: "Mode: NOT CONFIGURED — extraction will fail (set OPENAI_API_KEY)"
```

`buildDemoExtraction()` **deleted outright**, not left as dead code — a fabricated-row generator sitting in the file is an invitation to wire it back in "just for local dev". **No caller regressed:** `runExtraction()` (upload branch) and `runSnapshotBatchRescan()` both already branch on `!response.ok` and surface `detail`, so the error reaches the existing UI unchanged; with the key present, `/api/extract` still reaches OpenAI (no 503).

---

### Regression tests + mutation results

| Mutation (bug deliberately reintroduced) | Suite |
|---|---|
| Containment floor back to 0.5 (inert — original bug 1) | **2 fail** (both real-pair tests) |
| Structural tag check removed (original bug 2) | **1 fail** (run-together test) |
| Both reverted | **75 pass / 0 fail** |

Tests use the **real** bboxes and **real** tag strings from the database, not synthetic ones, and pin both rejected attempts above (including the `.DNV.` false positive) so they cannot be reintroduced.

---

### A FLAW I INTRODUCED AND THEN FOUND — the scorer became unfalsifiable

After pointing the harness at the pipeline's own duplicate predicate, precision came back at a beautiful **1.000 on almost every document**. That is the "too clean" signal, and it was wrong: the register has **already** been through `mergeDuplicateDetections`, so re-testing it with **the same predicate** can never find a duplicate. `dup = 0` on all 23 runs, **by construction**. It was the exact mirror of the old bug — a metric that always fired, replaced by one that never can. **A metric that cannot fail is not a metric.**

`scripts/scoreRuns.mjs` (new) now reports **both bounds**, and the report says which is which:
- **GEOMETRIC (optimistic)** — the pipeline's own predicate. Confirms the merge is self-consistent; it can say nothing more.
- **TEXTUAL (pessimistic)** — any repeated `tag|category`, no geometry. The definition behind the 55%→85% baseline, so the only number comparable to it. It over-counts, because it penalises line labels legitimately repeated along a pipe run.

True precision lies between them and **cannot be pinned down without the manual labels being produced separately.**

---

### FULL EXTRACTION PASS — 8 P&IDs, 23 doc-runs, live `gpt-5.4-mini`, temperature 0

Document set confirmed first: the database holds **19** documents, but 11 are `.docx`/`.xlsx` context files, export artifacts and a reference guide. **8 are actual P&ID drawings** — the same 8 used throughout.

| Doc | Runs | Register rows | TP | FP | P (textual) | P (geometric) | FP breakdown |
|---|---|---|---|---|---|---|---|
| 01062 | 2 | 15–46 | 14–46 | 0–1 | 98% | 100% | dup 1 |
| 01063 | 2 | 30–45 | 30–39 | 0–6 | 92% | 100% | dup 6 |
| 01064 | 3 | 3–19 | 3–18 | 0–1 | 94% | 94% | empty 2 |
| 01065 | 2 | 4–42 | 4–41 | 0–1 | 98% | 100% | dup 1 |
| 01066 | 3 | 44–74 | 41–70 | 2–4 | 95% | 99% | empty 1, malformed 1, dup 7 |
| 01067 | 3 | 18–23 | 18–22 | 0–1 | 98% | 100% | dup 1 |
| 0446 | 2 | 41–55 | 34–41 | 7–14 | 78% | 78% | **malformed 21** |
| G60 | 2 | 7 | 3–4 | 3–4 | **50%** | 93% | empty 1, dup 6 |

**POOLED over 553 register rows: 91% textual / 95% geometric.**

**Instability (row-count swing on byte-identical input) — NOT averaged away:**
- **01065: 4 → 42 rows (10.5×)** — the worst offender, and a **new** finding; it was not previously flagged as unstable.
- **01064: 3 → 19 (6.3×)** · **01062: 15 → 46 (3.1×)** · **01066: 44 → 74 (1.7×)** · 01063 1.5× · 01067 1.3× · 0446 1.3× · G60 flat.
- **01066 also fails outright under load:** 4 of 7 attempted runs **timed out** at 240s and needed `HARNESS_LLM_TIMEOUT_MS=600000`+ to complete. That is an availability defect, not just slowness.

**Two documents carry the remaining FPs, and they are different problems:**
- **0446 (78%)** — 21 malformed tags, all OCR run-togethers *with embedded spaces*, e.g. `007102.100.0.PM.103. 50(2").FD1.P 007102.100.0.PM.103. 50(2").FD1.P 50(2") 50(2")`. Correctly caught as FPs by the new structural check; the underlying OCR fragmentation is unfixed.
- **G60 (50% textual / 93% geometric)** — `HV04A` appears **4× in one run** with *disjoint* boxes, so the merge correctly refuses to collapse them under its own rule. Whether those are 4 real instances or 4 detections of one valve **cannot be settled without ground truth**. G60 also flips categories between runs (`equipment` ↔ `instrument`). This 7-row document is the clearest demonstration of why both bounds are reported.

### Comparison to the last full baseline (55% → 85% pooled)

**Pooled precision moved 85% → 91% (textual, the like-for-like definition).** The gain comes from the malformed-tag fix and from real duplicates finally being merged. **But the comparison is not clean and must not be quoted as a tidy +6pp:** the duplicate-merge fix changes the *rows* and the scorer fix changes the *yardstick*, in the same cycle. The textual column is the honest like-for-like number; the geometric column (95%) is a bound, not an improvement.

**Nothing regressed.** The dominant FP class inverted: duplicates were 83% of FPs at baseline and are now **22 of 45** across 23 runs, while **malformed tags (21) are now concentrated almost entirely in one document (0446)**.

### ⚠️ PRECISION HERE IS A PROXY, NOT GROUND TRUTH

Every precision figure above is the **harness proxy** — "TP" means *well-formed, unique, non-empty tag*, not *verified correct against the drawing*. **Manual ground-truth labels do not exist yet** (in progress separately). A row can be a perfectly-formed tag the model invented and this metric will score it a true positive. **Recall remains entirely unmeasurable.** These numbers are a regression signal, not a statement of accuracy.

---

## 2026-07-12 — Step 3: multi-run review wired end to end — VERIFIED RUNNING (endpoint, compiler, seed label store, UI)

Builds on Step 2 below. `reviewCompiler.js` was previously written but connected to nothing; it is now reachable, persisted, visible, and **exercised against the live OpenAI path**.

### ✅ VERIFICATION — all of this was actually run, not reasoned about

| Check | Result |
|---|---|
| `npm run build` (`tsc -b` + Vite, incl. the `main.tsx` UI changes) | **PASS** — compiles clean, built in 1.61s |
| Guard: `runs: 1` rejected | **PASS** — HTTP 400 `REVIEW_RUNS_TOO_FEW` |
| Guard: `runs: 99` over cap | **PASS** — HTTP 400 `REVIEW_RUNS_OVER_CAP` |
| Guard: missing `acknowledgeCost` | **PASS** — HTTP 400 `REVIEW_COST_NOT_ACKNOWLEDGED` |
| Guards make **zero** LLM calls | **PASS** — 0 `openai_response` rows logged across all three |
| SQLite migration idempotent | **PASS** — re-running `migrate()` does not throw on the `ALTER TABLE`s |
| End-to-end N=3 on 01067 (live `gpt-5.4-mini`) | **PASS** — HTTP 200, 3/3 runs compiled |

**End-to-end result (01067, N=3):** register-eligible rows per run `[8, 18, 29]` — a **3.6× swing on byte-identical input**. Compiled to 23 register rows: **7 unanimous / 10 majority / 6 minority**. All 6 minority rows were forced to `needs_attention` in the database, as designed. Chips rendered on all 23 rows. The label store gained **29 pseudo-labels** (8 high / 10 medium / 11 low). Banner totals equal table rows (23 = 23).

### 🐞 A REAL BUG THE END-TO-END TEST CAUGHT — it would have silently destroyed the whole feature

The first live run came back **100% unanimous: 69 of 69 rows at 3/3, zero disagreement, swing 1.0.** That is not what the K=8 sweep found on this same document (14 of 36 candidates were singletons). Cause: `runValidationPass` recorded **every** validated row, including rejected ones, whereas the sweep had recorded only **register-eligible** rows.

**The nondeterminism does not live in which candidates the model *answers* — it answers nearly all of them, every run. It lives in which rows *survive validation*.** Compiling over the unfiltered set therefore made every row unanimous *by construction*: a wall of green 3/3 badges that means nothing, shown to a reviewer as evidence of trustworthiness. That is exactly the "laundering nondeterminism into false confidence" failure the UI warning was written to prevent — and the feature would have shipped doing it.

**Fixed:** the compile now runs over register-eligible rows only — the population the reviewer actually sees, and the one the K=8 sweep was calibrated on. Same three runs, opposite conclusion: `[8, 18, 29]` rows with 6 genuine minority rows, instead of `[69, 69, 69]` with none.

**Second bug, same root cause:** the banner summarised the *pre-merge* set, so it would have announced "69 unanimous" above a table showing 17 rows — a number the reviewer could not reconcile with anything in front of them. Band counts are now computed **after** the spatial merge, from exactly the rows that reach the register. Verified equal (23 = 23).

**Cleanup:** the 139 labels written by the two pre-fix sweeps were **purged**. They were not merely noisy — they were `high` by construction, i.e. systematically wrong, and the label store's entire value is being a training signal that can be trusted. The 29 labels from the verified sweep remain.

### Added — `tests/reviewAgreement.test.js`, and the seam it pins

The bug lived inside `processDocument`, which needs a database, OCR and a live LLM — untestable. So the filter-and-compile step was extracted into one exported, pure seam, **`compileEligibleReviewRuns(passes)`** (`pipeline.js`), and `isRegisterReviewItem` is now exported. `processDocument` calls the seam; the tests pin it.

Four tests, covering both ways this can regress:
- a candidate rejected in 2 of 3 runs compiles to **1/3 `low`**, not 3/3 `high`, and is forced to `needs_attention`;
- a candidate rejected in *every* run is **absent from the register**, rather than appearing as a fabricated row wearing a perfect 3/3 badge;
- bands must **spread** across runs rather than being unanimous by construction;
- **`isRegisterReviewItem` itself excludes rejected rows** — the back door, where widening the predicate silently restores the bug while the compile path still looks correct.

**Verified by mutation, not just by passing.** A green test proves nothing until it has been seen to go red for the right reason:
- Reintroducing the original bug (dropping the eligibility filter from the compile) → **3 tests fail** (68 → 65 pass).
- Widening `isRegisterReviewItem` to admit rejected rows, leaving the compile path untouched → **the predicate test fails** (68 → 64 pass).
- Both mutations reverted → **68/68 pass**, `npm run build` clean.

**Full suite: 68 pass, 0 fail. Build: clean.** Step 3 is complete and verified end to end.

### The invariant, stated once so it is not lost

**Multi-run agreement is only meaningful over the register-eligible population.** Agreement measures whether a row *survives validation* repeatedly — not whether the model *answers* about it repeatedly (it answers about nearly everything, every time). Any future change to what `isRegisterReviewItem` accepts changes what agreement *means*, and the tests above are what forces that to surface.

### Added — `POST /api/documents/:id/review-runs` (`server/index.js`)

Reviewer-invoked multi-run review. **The "not default-on" constraint is enforced in code, not by convention** — three independent guards:

1. **`/process` cannot be coaxed into multi-run.** It does not read `reviewRuns` from the body at all, so no client can enable N runs on the normal extraction path. `processDocument`'s own default remains `DEFAULT_REVIEW_RUNS = 1`.
2. **`runs` must be ≥ 2**, hard-capped at `MAX_REVIEW_RUNS = 8`. Asking for 1 run is rejected with `REVIEW_RUNS_TOO_FEW`, pointing the caller back at `/process` — so this route can never be quietly adopted as a drop-in replacement that becomes the default path.
3. **The cost must be acknowledged**: `acknowledgeCost: true` or the request is rejected with `REVIEW_COST_NOT_ACKNOWLEDGED`. A UI that forgets to ask the reviewer cannot spend N× the money by accident.

There is no env var or config default anywhere that can turn this on fleet-wide.

### Added — the seed label store (`candidate_agreement_labels`, `storage.js`)

Append-only, one row per candidate per sweep, keyed by `candidate_id`. **This is the reason multi-run review is worth its N× cost**: with no ground truth, how often a candidate survives independent validation is the cheapest available proxy for the labels we lack. Unanimous candidates are near-free pseudo-labels; the disagreement band is where human labelling effort should be aimed. Written *before* the spatial duplicate merge, because that merge collapses rows by geometry and would destroy the one-row-per-candidate mapping the store exists to hold.

The register (`validated_extractions`) also gains `candidate_id`, `runs_validated`, `runs_total`, `agreement`, `agreement_level` — **NULL on every single-run extraction**, which is the truthful value: *no agreement was measured*, which is not the same as zero agreement.

### Changed — `processDocument` runs N passes and compiles them (`pipeline.js`)

Order is load-bearing: **N runs → exact-key compile on `candidateId` → agreement → spatial duplicate merge → register.** The passes run concurrently (N× the tokens, ~1× the wall-clock). At `runCount === 1` the path is byte-for-byte the old behaviour — no compile step, no agreement fields. If every pass is skipped (no API key, provider refusal) the page is skipped as before.

### Added — UI: agreement column + document-level instability banner (`main.tsx`, `styles.css`)

Per-row chips read **"2/3 runs"**, never a percentage or a grade — a percentage invites the row to be read as a probability of correctness, which it is not. **Agreement measures how repeatable the model's decision was, not whether it was right: a candidate the model is consistently wrong about scores 3/3.** That caveat is in the chip tooltip and in the banner.

**The instability finding is surfaced above the table, not buried in a tooltip.** When a document's register row count swings ≥1.5× across runs of byte-identical input, a red banner states plainly that *the document is unstable and multi-run review does not fix that*, shows the actual per-run row counts, and warns that a 3/3 badge means the model was self-consistent about that row — **not** that the document's extraction is trustworthy. The swing is computed from the sweep's own runs, not a hardcoded list of known-bad documents, so it stays correct for documents nobody has characterised yet. (On 01066 this fires hard: 30 → 209 rows.) The agreement column and banner are absent entirely on single-run extractions — no placeholder, because a placeholder reads as a measurement.

### N = 3 is a starting default, and N = 5 is UNMEASURED — not rejected

`REVIEW_MODE_RUNS = 3`. **N=5 has not been ruled out; it has never been tested.** Judging a given N requires two *disjoint* n-run samples, i.e. K ≥ 2N, so evaluating N=5 needs **K ≥ 10 runs per document** and the sweep only has K=8. Anyone with budget for a K=10 sweep should revisit this: on the two unstable documents the majority-band reproducibility was still climbing at the top of the measurable range (01066: 0.609 at N=3 → 0.708 at N=4), so a larger odd N may well be better. It was not chosen because it is not *justified*, not because it is wrong.

---

## 2026-07-12 — Step 2: agreement curve MEASURED, N derived, one threshold corrected, evidence made auditable

Follows the Step 1 decision record below. Three things happened: a **provenance audit** of code found uncommitted in the working tree, a **re-derivation of every parameter** from the raw sweep, and the **persistence of the evidence** so no future reader has to take a comment's word for it.

### Provenance: the citations in `reviewCompiler.js` were REAL. The suspicion of fabrication was wrong.

`server/lib/stages/reviewCompiler.js` was found untracked in the working tree, written **after** the Step 1 entry that says "No code changed. Awaiting approval before Step 2" (file mtimes 16:03–16:17 vs CHANGELOG 15:20), and it cited precise figures — "K=8 sweep", "Jaccard 0.867 → 0.611", "singletons 36-39%" — with **no supporting artifact anywhere in the repo**. `scripts/precisionHarness.mjs` has no `candidateId` instrumentation, so it plainly could not have produced them. That looks exactly like invented data.

It was not. Session transcript `2bafb38c` (2026-07-12 15:08–15:16) shows a genuine K=8 sweep: a real instrumented script, real `Bash` tool results, and **every figure matches the tool output exactly**. The work was sound. The failure was that the raw data and the analysis script were written to a **`/private/tmp` session scratchpad** and never committed, and no CHANGELOG entry was ever written. *Unverifiable-but-true is indistinguishable from invented* — it cost a later session a full forensic pass to tell the difference. That is the actual defect, and it is now fixed.

**Added — the evidence, in the repo, where the code that depends on it can be checked against it:**
- `docs/measurements/agreement-curve/curve_{01064,01066,01067}.json` — raw per-run, per-candidate observations (K=8 each). *(`data/` is gitignored, so it was not a valid home; `docs/` is tracked.)*
- `docs/measurements/agreement-curve/README.md` — provenance, schema, and how to reproduce.
- `scripts/agreementCurve.mjs` — the sweep collector (recovered from the scratchpad before macOS purged it).
- `scripts/agreementCurveAnalysis.mjs` — **new**, independent re-derivation. Free, no API calls: `node scripts/agreementCurveAnalysis.mjs`.

**Cost incurred:** 3 additional `gpt-5.4-mini` validation runs on 01066 (170 candidates), taking it from K=5 to K=8. Necessary because judging a given N requires two *disjoint* n-run samples (K ≥ 2N), so **K=5 could not validate N=3 at all** — the "validate on 01066" step was impossible with the data on hand.

### Parameter audit — contaminated vs. under-derived vs. justified

No parameter was contaminated by fake data, because no data was fake. But one was never derived from the data at all:

| Parameter | Verdict | Action |
|---|---|---|
| `AGREEMENT_HIGH = 0.8` | **WRONG — never derived from the curve.** Its own comment admitted it: *"chosen to map cleanly onto the default N=3"*. Re-measured, a ≥0.8 gate is **the worst auto-include gate on all three documents** (J = 0.932 / 0.414 / 0.482). It is also non-monotonic in N: it demands unanimity at N=3 *and* N=4, but only 4/5 at N=5. | **Removed.** |
| `AGREEMENT_MEDIUM = 0.5` | **Justified by the data** — strict majority is the best auto-include gate everywhere (J = 1.000 / 0.636 / 0.609 at N=3). But as a *ratio* it degenerates at even N, admitting a 2/4 coin-flip tie as a "majority". | **Kept as a concept, re-expressed as a count** (`isMajority`, strict `k > N/2`). |
| `MAX_REVIEW_RUNS = 8` | **Under-documented, value fine.** A safety cap on worst-case spend. Its equality with the sweep's K=8 is a coincidence, not a derivation. | Kept; comment now says so. |
| `DEFAULT_REVIEW_RUNS = 1` | Correct by design — review mode must never become the default production path (N× API spend). | Kept. |
| **N (runs in review mode)** | **Was never encoded anywhere** — the actual deliverable of Step 2 was missing. | **Added: `REVIEW_MODE_RUNS = 3`.** |

**Changed — `reviewCompiler.js` now bands by run COUNT, not by a ratio:** `high` = unanimous (`k === N`), `medium` = strict majority (`k > N/2`), `low` = the rest. At the recommended N=3 this is **byte-identical** to the ratio bands it replaces (3/3, 2/3, 1/3) — verified — so there is no behaviour change at the default, only coherence at every other N. At N=4 a 2/4 tie is now `low` (flagged for a human) rather than silently auto-included.

**N = 3, derived:** N must be **odd** (at even N a tied candidate can never reach a strict majority, so the extra run buys only cost), and **N=3 is the largest odd N that K=8 can validate** (N=5 would need K≥10, which we have not measured — so N=5 is *unjustified*, not *rejected*).

### A claim that did NOT survive re-measurement

The prior session's headline — *"any-hit inclusion gets actively WORSE as N grows"* — **is true only on 01067** (J 0.867 → 0.611). On 01064 it *improves* (0.522 → 0.763) and on 01066 it *improves* (0.480 → 0.642). It was generalised from a single document into a law. Majority is still the better gate, but not for that reason. Recorded in the code so it is not reintroduced.

### The honest limit, stated plainly

**N runs do not make an unstable document stable.** On 01066, two reviewers each running N=3 still agree only **~61%**. Its register still swings 30 → 209 rows across runs of byte-identical input. The review layer makes that instability *visible* and bands it; it does not cure it. Its value is the visibility and the pseudo-label yield — not a fix.

### NOT done yet (explicitly, so nothing is assumed shipped)

`reviewCompiler.js` is **still not wired into anything**: no `POST /api/documents/:id/review-runs` endpoint, `processDocument` computes `runCount` but does not yet run N validations or call `compileReviewRuns`, no agreement column in the UI, and **no seed label store**. Threading `candidateId` (`pipeline.js`, `contracts.js`, `rowAssembly.js`) is done and correct — the model's echoed id is resolved against the real candidate set, so a hallucinated id becomes `undefined` rather than a bogus join key.

---

## 2026-07-12 — DECISION RECORD: multi-run review layer + path off paid LLM validation (Step 1, no code changed)

**Decision record only — no code changed.** Evaluates options A / B1–B4 against two goals that partly conflict: fix the run-to-run instability *now*, and move off paid LLM API validation *later*.

### Three findings that constrain the design (verified, not assumed)

1. **Everything before the LLM call is deterministic — confirmed empirically.** Across all 30 runs, `symbols` and `candidates` have exactly **one distinct value per document** (01066 always 170 candidates / 84 symbols; 01064 always 39 / 80; 0446 always 63 / 2). **100% of the observed variance originates in the LLM validation call** (01066's `aiResults` across runs: 61, 248, 180, 170 — from the same 170 candidates). This validates Option A's core premise: `candidateId` is a sound cross-run join key.
2. **`candidateId` is NOT currently on the register row — Option A cannot be built without a small fix first.** The LLM *does* echo it (`openaiValidation.js:364` sends `id: candidate.id`; it is a **required** schema field at line 280), but `assembleValidatedRow` (`rowAssembly.js:21`) stamps a synthetic per-run `id: ids.valId` (`v-0`, `v-1`…) and **drops the candidate reference entirely**. A `candidateId` field must be threaded through before any cross-run compilation is possible. Small, additive, no behaviour change.
3. **The model does not return 1:1 results per candidate** (01066: 248 results from 170 candidates; 01063: 111 from 91). So the join is **one-candidate-to-many-results**, not one-to-one. The compiler must aggregate a *set* of results per candidateId per run, not assume a single row.

### `duplicateMerge.js` reuse — CHECKED, and the answer is NO (reporting as requested)
Not feasible, and it would be the wrong tool. `mergeDuplicateDetections` is a **fuzzy spatial** dedup: it compares tag/text similarity plus box geometry (IoU ≥ 0.45 or containment ≥ 0.5) to collapse two detections of one physical element *within a single run*. Cross-run compilation is a fundamentally different operation: an **exact-key aggregation** on `candidateId`, where geometry is irrelevant (the same candidate in run 1 and run 3 is the same candidate *by definition* — no similarity test needed, and applying one could only introduce error). Forcing the cross-run join through `duplicateMerge` would mean re-deriving an identity we already know exactly.
**However, `duplicateMerge.js` is still needed — as the step AFTER compilation.** The correct pipeline is: *N runs → exact-key compile by candidateId → agreement scoring → `mergeDuplicateDetections` on the compiled set → register.* So it is reused, but in its existing role, not extended into a second merge system. **Net: no parallel merge system is created.**

### Option assessment

| Option | Fixes instability? | Fixes recall-unmeasurability? | Fixes API cost? | Effort | Additive or rework? | Depends on |
|---|---|---|---|---|---|---|
| **A — multi-run review layer** | **Yes, directly** — converts nondeterminism into a measured agreement signal | **Partially** — union across runs recovers rows any single run drops; agreement rate is a *proxy* for the trust we can't measure. Does **not** create ground truth. | **No — makes it WORSE (N× validation cost)** | **Small–Medium** | **Additive**, sits on top of the existing dual gate; needs finding 2's small fix | Nothing |
| **B1 — self-consistency / ensemble voting** | Same mechanism as A | Same as A | Same as A | **Zero** — it is *evidence*, not code | N/A | N/A |
| **B2 — synthetic data → custom YOLO detector** | **No** — the LLM still validates, so the swing remains | **No** (but closes the zero-equipment-detection recall *gap*) | **Only partially — see the trap below** | **Large** | Reworks the detection stage | Committing to a training project; GPU/infra |
| **B3 — GFL + adaptive NMS (dense-symbol arch)** | No | No | Same as B2 | **Large** | Reference architecture *for* B2, not a separate track | B2 |
| **B4 — tags + topology reframing** | No | Changes what recall even *means* | Indirectly | **Large** | **Rework + a product decision** | **Your call on target output** |

### The trap in B2/B3 that must be named
**B2 replaces the *detector*. It does not replace the *validator* — and the validator is what we pay OpenAI for.** Swapping OpenCV heuristics for a trained YOLO model removes zero API calls; `validateCandidatesWithAI` still runs on every candidate. If the goal is genuinely "stop paying for LLM API calls", B2 alone **does not achieve it**, and adopting it while believing otherwise would burn a large project on the wrong bottleneck. Killing the API bill requires replacing the *validation* step with a local model — which is a **distillation** problem, and that needs labelled training data we do not have.

### RECOMMENDATION: build A now — and explicitly as the data-acquisition engine for B2/B3, not as a stopgap

**Build Option A**, with agreement-rate-as-a-signal (not a hard majority cutoff) as the default reconciliation.

**Answering the explicit question — is the review layer a stopgap, or durable? Honest answer: durable, but not for the reason the framing assumes, and with one caveat.**

- **The caveat first (the code does *not* transfer).** A trained YOLO detector has no "candidates" — it emits boxes. Compiling *its* runs across test-time augmentations is a **spatial** problem (NMS / weighted box fusion), not a key-join. So the specific `candidateId`-join implementation would **not** be reused verbatim in an ML-only world. Anyone claiming "the same compilation logic just carries over" is wrong at the code level.
- **But the design pattern is durable**, because *any* stochastic model benefits from multi-sample consensus — test-time augmentation + box fusion is exactly this pattern, and it is standard practice for production detectors. So the *concept* and the reviewer-facing agreement UI survive the migration intact.
- **And here is the real argument, which reframes the cost objection.** We have no ground truth, and that blocks everything (recall measurement, threshold calibration, and — critically — training any local model). **The agreement rate is the cheapest available proxy for the labels we lack.** Candidates validated 5/5 across independent runs are near-free **pseudo-labels**; the 1–4/5 disagreement band is precisely where scarce human labelling effort should be spent, instead of labelling whole drawings blind. That means:

  > **Option A is not a stopgap that gets thrown away. It is the mechanism that produces the labelled dataset required to train the local model that eventually eliminates the API bill.** It converts N× API spend from a recurring cost into a **one-off investment that buys training data** — using GPT-5.x as a *teacher* to be distilled into a local student model, which is the actual, standard path off a paid API.

**Therefore the cost multiplier is acceptable *if and only if* the review layer is scoped correctly:**
- It must be a **reviewer-invoked mode (button press, on selected documents)** — explicitly **not** default-on for every production extraction. Default-on would multiply the production bill by N for no benefit that a single run plus the agreement model can't later provide.
- Its output must be **persisted as candidate labels**, otherwise the N× spend is genuinely wasted and it *is* just a stopgap.

### Recommended sequence
1. **Now — Option A** (Small–Medium): thread `candidateId` through row assembly; compile N runs by exact key; report agreement rate per row in the UI; persist the per-candidate agreement record as the seed label store. Parallelise the N calls for latency; cost is ~N× validation, stated up front.
2. **Next — close the ground-truth gap** (`DEBUG_MAP.md` row 1) using A's disagreement band to target the labelling effort. This unblocks 5 of the 13 open issues.
3. **Then — B2/B3 as a separate, scoped proposal** (not started here, per instructions), and explicitly extended to cover **validator distillation**, not just detection — otherwise it will not reduce the API bill.
4. **B4 — deferred**: a product decision about the target output, not a technical one. Should not be bundled into the above.
5. **B1 — no work**: it is the citation that Option A is an evidence-backed method rather than a guess. Recorded, not built.

### Open item that must be measured, not guessed (flagged honestly)
The task asked to derive **N** from "our own 30-run sweep data". **That data cannot answer it** — the harness recorded only aggregate counts per run (and tag lists for 4 runs); it **never recorded `candidateId` per run**, so no per-candidate agreement curve can be reconstructed from it. Determining where agreement stabilises therefore requires a **dedicated instrumented run** (cheap: 5 runs on the small docs 01064 (39 candidates) and 01067 (70)). N will be **measured in Step 2 and reported**, not assumed. Provisional default pending that measurement: **N=3** (the smallest N that can break a tie), to be revised by the data.

**No code changed. Awaiting approval before Step 2.**

---

## 2026-07-12 — Full debug pass: every known issue mapped into `DEBUG_MAP.md` (NO FIXES APPLIED)

**Diagnosis and mapping only — no application code changed.** Re-read the entire CHANGELOG back to the original architecture investigation, compiled every issue ever identified (fixed, partially fixed, flagged-but-not-fixed, or newly surfaced as a side effect), and **re-verified each one live against the current working tree** rather than restating prior findings.

### Output location: [`DEBUG_MAP.md`](DEBUG_MAP.md) — 13 issues, ordered by severity × how blocking
Deliberately a **new file, not a CHANGELOG entry**: this is *status that changes*, and it needs to be edited in place as issues close. The CHANGELOG is append-only history, so a status table living here would silently rot. `DEBUG_MAP.md` carries a "last verified" date and is meant to be updated, not appended to.

### Three things this pass found that were not previously known

1. **NVIDIA is 100% broken, and it is now root-caused** (open since 2026-07-10 as "produces zero results, cause unknown"). An `NVIDIA_API_KEY` is now present in `.env` — it was not before — so the path was **live-tested for the first time**: 9 candidates → **0 results in 1s**, `skipped: true`, reason **`Unsupported parameter(s): 'extra_body'`**. Cause: `openaiValidation.js:212` sends `extra_body: { chat_template_kwargs: {...} }` in the raw HTTP body. **`extra_body` is a Python OpenAI *SDK* convention** (the SDK unwraps it client-side); it is not a wire-format field, so the API rejects the whole request. Every NVIDIA call has always failed, silently — `pipeline.js:84` treats `skipped` as a soft warning and returns an empty register with no error. **One-line fix, highest value-per-effort item on the board.**

2. **The temperature-0 determinism fix was never applied to the NVIDIA path** (`openaiValidation.js:209` still sends `temperature: 0.2`, `top_p: 0.95`). Latent only because NVIDIA never returns anything; the moment item 1 is fixed, NVIDIA inherits the exact nondeterminism problem the OpenAI path just spent a cycle removing. Fix the two together.

3. **The methane enum is duplicated in FOUR places, not two** as previously logged — `server/index.js:155`, `openaiValidation.js:322` (schema), `openaiValidation.js:349` (the prompt text re-lists the values as a string), and `src/main.tsx:140` (TS union). Nothing enforces agreement on a hazard-adjacent field.

### Two findings that update/contradict earlier conclusions

- **Sparseness does NOT confer stability — this reverses a standing assumption.** `ENI_…0446`, the "well-behaved 100%-precision sparse document", is the **worst** instability offender of all 8: its register held **3, 34, 49, 54** rows across four runs of byte-identical input — an **18× swing**. Its perfect precision was masking near-total content loss on one run. (`01064` 6.2×, `01066` 3.9×; the other five docs are stable at 1.2–1.7×.)
- **The duplicate-merge metric is invalid, so "fix #3 failed" is not yet a safe conclusion.** `duplicateMerge.js:33-40` merges same-tag rows only when they *spatially overlap* — deliberately, to protect line labels legitimately repeated along a pipe run. But the harness scorer (`precisionHarness.mjs:91`) counts **any** repeated `tag|category` as a duplicate FP with **zero geometry**. Confirmed live: the scorer penalises `50.0.AB.037 [pipeline]` on 01067 — precisely the case the diagnosis said must *not* be merged. Duplicates are 83% of all remaining FPs, but an unknown share of them may be **correct rows the metric is wrongly punishing**. The scorer must be fixed before the merge logic is touched again.

### Confirmed still true (re-checked, not assumed)
- **No ground truth exists anywhere in the repo** — recall remains unmeasurable, and this blocks 5 of the 13 rows (flagged 🔒 in the map).
- **Zero dedicated symbol detection for pumps/tanks/compressors/heat exchangers** — `detect_symbols.py` still has exactly two detectors (instrument circles, generic valve-like shapes), both silently truncating at `[:80]`. Unlabeled equipment has *no path into the register at all*.
- **Demo fallback still returns fabricated rows on HTTP 200** when no key is set (`server/index.js:408-410`), still reachable from the live "Rescan snapshots" feature.

### Recommendation on Part 2 (the architecture refactor)
**Premature.** See the map's verdict — the top unresolved item (row 2, an 18× run-to-run swing) is a *behavioural* defect in the confidence gate, not a structural one; refactoring around it would preserve it behind cleaner seams, and we would have no recall metric with which to prove the refactor changed nothing. Fix the small unblocked items (NVIDIA, scorer honesty, methane enum, demo fallback) and settle the ground-truth decision first.

---

## 2026-07-12 — Part 1 fix validation: COMPLETE multi-run readout (supersedes the partial 01062-only result)

**Status: final, not partial.** 30 valid document-runs across all 8 test documents (3–4 runs each, `scripts/precisionHarness.mjs`, live OpenAI `gpt-5.4-mini`, temperature 0). The one gap in the earlier pass (`01066` run 3, LLM timeout at 240s) was refilled with an 480s timeout. No application code was changed for this entry; the only edit was a measurement-only addition to the untracked harness (a `--tags` flag that dumps register tags so the true-positive proxy can be audited).

### Headline
**Precision: 55% → 85% pooled (868 TP / 1023 rows over 30 runs).** Per-full-sweep pooled precision was 86% / 87% / 88% — the headline is stable across sweeps. **Recall: still not measured, and cannot be, with this harness** (see "Recall" below — a correction to the task framing, not a result).

### Per-document (all valid runs, range shown)

| Doc | n | Precision per run | Range | Base | Δ | TP per run (recall proxy) | Base TP |
|---|---|---|---|---|---|---|---|
| ENI_…01062 | 4 | 92%, 97%, 97%, 95% | 92–97% | 43% | **+52pp** | 47, 61, 58, 35 | 42 |
| ENI_…01063 | 3 | 94%, 81%, 84% | 81–94% | 80% | +6pp | 33, 30, 36 | 37 |
| ENI_…01064 | 4 | 96%, 95%, 100%, 75% | **75–100%** | 91% | +1pp | **24, 20, 8, 3** | 10 |
| ENI_…01065 | 4 | 81%, 74%, 63%, 81% | 63–81% | 78% | **−3pp** | **35, 26, 17, 33** | 49 |
| ENI_…01066 | 4 | 80%, 85%, 77%, 65% | 65–85% | 76% | +1pp | **32, 71, 17, 55** | 16 |
| ENI_…01067 | 4 | 71%, 79%, 88%, 86% | 71–88% | 6% | **+75pp** | 20, 15, 22, 18 | 3 |
| ENI_…0446 | 4 | 100%, 100%, 100%, 100% | 100% | 100% | +0pp | **34, 49, 54, 3** | 8 |
| DOC-G60 | 3 | 33%, 44%, 46% | 33–46% | 38% | +3pp | 3, 4, 5 | 3 |

### False positives by type (155 total over 30 runs) — the composition inverted

| Type | Baseline (1 run, 304 rows) | Now (30 runs, 1023 rows) | Rate change |
|---|---|---|---|
| Empty-tag echoes | 94 (31% of rows) | **6 (0.6%)** | **essentially eliminated** |
| Duplicates | 41 (13.5%) | 128 (12.5%) | **barely moved** |
| Malformed | 1 (0.3%) | **21 (2.1%)** | **~7× worse** |
| Other | 0 | 0 | — |

**Fix #1 (empty-tag gate) + #4 (region suppression) worked, and they are the entire precision win.** Fix #3 (duplicate-merge containment) did **not** materially work: duplicates are now **83% of all remaining false positives**.

### Answering the instability question directly (01067 and 01064)
- **01067 — the 6% outlier is genuinely fixed.** 71%, 79%, 88%, 86% across four runs. It never collapses. Its TP count is the *most* stable of any document (15–22). The catastrophic failure mode is gone, not merely re-rolled.
- **01064 — NOT consistent. The instability did not disappear; it MOVED from precision to recall.** Precision reads 96/95/100/75%, but the register holds **24, 20, 8, then 3 rows** across four runs of byte-identical input — an 8× swing. Precision stays high only because the few surviving rows are clean; the pipeline is silently dropping most of the real content on some runs.
- **This is the general pattern, not an 01064 quirk.** `0446` produced 34, 49, 54, **3** TP; `01066` produced 17, 32, 55, 71. The `confidence < 65` knife-edge described in the 2026-07-11 diagnosis is still there — the fixes stopped junk from crossing it *upward* into the register, but real rows still fall *below* it nondeterministically. Precision is now stable; **recall is wildly unstable, and was previously invisible because precision noise dominated it.**

### Regressions (things that got worse)
1. **ENI_…01065 — worse on both axes.** Precision 63–81% vs 78% baseline (below baseline on 2 of 4 runs); TP 17–35 vs 49 baseline (**0.57×** — it lost real rows). Its 8 duplicate FPs are same-tag valve bubbles (`190.0.RB.012`, `190.0.RB.005`) at non-overlapping positions — exactly the class fix #3 declines to merge.
2. **Malformed FPs up ~7×** (0.3% → 2.1% of rows). The widened tag regex admits more OCR garbage: `"420.0.RB.013420.0.RB.014"` (a run-together fragment) now passes `isAllowedTag`.
3. **ENI_…01063 — TP down** (30–36 vs 37 baseline, 0.89×) despite precision up.
4. **DOC-G60 — effectively unchanged** (33–46% vs 38%). Its FPs are all duplicates, so none of the four fixes touch it.

### Measurement-validity caveats (must be read with the numbers above)
- **The scorer shares `isAllowedTag` with the code under test.** Fix #2 widened `TAG_PATTERNS`, and the harness uses `isAllowedTag` to decide true-positive vs malformed — so the fix moved both the system and the instrument. **Audited and bounded:** of 343 distinct stored tags, the widening newly admits only **11**, of which 10 are genuine Client tags (`007102.550.0.PB.001.A/B`, `007102.470.0.EE.001/002`) and 1 is junk (`420.0.RB.013420.0.RB.014`). So the 55%→85% gain is **not** an artifact of moving the goalposts — the empty-tag collapse (94→6) does the work, and that fix *removes* rows rather than reclassifying them. But the malformed count is partly definitional and should not be trusted to 1-row precision.
- **"True positive" = well-formed + unique tag.** It is a *syntactic* proxy, not a check that the tag exists on the drawing. It was visually spot-checked at baseline; it has **not** been re-spot-checked at this scale.
- **The duplicate FP count is measured with a geometry-free rule** (any repeated `tag|category` on a page counts as a duplicate), whereas `duplicateMerge.js` deliberately refuses to merge same-tag rows that do not spatially overlap — to avoid collapsing a line label legitimately repeated along a pipe run. So an unknown share of the 128 "duplicate FPs" may be **correct** rows the scorer is wrongly penalising. This must be resolved before spending more effort on fix #3: the metric and the code disagree about what a duplicate is.

### Recall — NOT measured (correction to the task framing)
The harness computes precision only. **There is no ground truth in this repo for any of the 8 documents**, so per-document recall cannot be computed, and none is reported here. The "25–30% baseline recall" in the 2026-07-11 entry was a **visual estimate on a single document (01066)**, not a measured metric, and nothing comparable exists for the other 7. The TP-count column above is offered as a *relative* recall proxy (same document ⇒ same unknown denominator ⇒ TP ratio tracks recall ratio); it points **up on 5 of 8 documents and down on 2** — but its run-to-run swing (3–54 on `0446`) is larger than the effect being measured, so **no honest recall delta can be quoted.** Establishing labelled ground truth on at least 2–3 documents is now the blocking prerequisite for any further recall claim.

### Verdict
Precision is genuinely and substantially fixed (**55% → 85%**, driven by the empty-tag gate and region suppression, confirmed across 30 runs), and the 01067 outlier is genuinely dead. **But the run-to-run instability was not eliminated — it was relocated to recall, where it is now the dominant unresolved problem** (up to 18× row-count swings on identical input), and the duplicate-merge fix did not deliver. This is not "Part 1 done, ship it."

### Files touched
- `scripts/precisionHarness.mjs` (untracked measurement tool) — added optional `--tags` flag emitting `rows[] = {tag, category, confidence}` per record, so the TP proxy and duplicate classification can be audited. Scoring logic unchanged.
- No application source (`server/`, `src/`) changed by this entry.

---

## 2026-07-11 — Diagnosis: root-causing the 4 precision/recall failure modes (NO FIXES APPLIED)

**Context:** Follow-up to the temperature-0 precision/recall readout below (55% precision / ~25-30% recall, bimodal). User asked for a precise map — not another fix-and-remeasure — of four specific failure modes: (1) the ENI_…01067 6%-precision outlier, (2) the 94 empty-tag symbol echoes, (3) the 41 missed duplicates, (4) the `low_confidence` rejection bottleneck. **Diagnosis only — no code was changed.**

**Method / data provenance (important):** The 55%/136-FP headline numbers come from the 2026-07-11 temperature-0 in-memory rerun, which was **not persisted** (teed to disk, now gone). So the *counts* below (46 FP on 01067, 94 empty-tag, 41 dup, 327 low_confidence) are quoted from that run's CHANGELOG entry. All *mechanism* findings here were reproduced **deterministically** against the persisted 2026-07-10 run in `data/extractiq.sqlite` (623 `ai_extraction_results` across 7 processed docs) by re-running the pure gates (`validateExtractionResult`, `calculateIoU`, `isAllowedTag`) read-only over stored rows — no new OpenAI spend. Where the stored run and the temp-0 rerun diverge, that divergence is itself a core finding (item 1). Rendered pages for 01067 and 01063 were opened and compared visually.

### Headline: the four failure modes are not four problems — they are mostly ONE problem seen from four angles
The dominant driver is **false Hough-circle detections** (`detect_symbols.py` → `symbol_instrument_circle` candidates). On the five dense Client drawings the pipeline generates **60–74 symbol candidates each** (vs 2 on 0446, the 100%-precision doc), and the large majority are circles found in notes/legend/revision/title blocks and on non-instrument shapes — not real instrument bubbles. Every one of them passes the only filter that exists (`candidates.js:186` `nearby.length === 0 → continue`) because a dense sheet always has *some* OCR text nearby. They are then sent to the LLM, and whether each becomes a rejected row or a false-positive register row is decided by a single hardcoded number (`confidence < 65`) landing inside the exact confidence band where the model's nondeterministic scoring of junk lives. Items 1, 2 and half of 4 are all this mechanism.

### 1. ENI_…01067 outlier (6% precision) — ROOT-CAUSED — **it is NOT a pathological document**
- **What it is:** a genuine, representative dense P&ID — `DOC-01067`, "Facility 550: Closed Drains, P&ID Vent and Closed Drains" (Client Project/Kent/Client). Real vessel (`007102.550.0.VA.001` closed-drains drum), two condensate-return pumps, dozens of instrument bubbles, valves, line labels. **Not** a title-block/notes-only sheet. It **will** appear in production; it is worth engineering for.
- **What the 46 FPs are:** the *same* empty-tag-symbol-echo + duplicate pattern as everywhere else, just far more of them surviving at once. In the stored run, 60 of 101 rows on this doc are `symbol_instrument_circle` candidates that the model returned with the literal placeholder tag `"instrument_circle"`, category `unknown`, confidence **5–20**, evidence text pulled from notes/legend/revision blocks (`"ISSUED FOR HAZOP"`, `"KBI | SSA | SAL"`, `"13.DELETED."`). Spatially spread across all quadrants (25 top-left, 25 bottom-left, …), i.e. circles firing on the whole text-dense lower third of the sheet.
- **Why it is an *outlier* rather than just "hard":** run-to-run LLM variance × the `confidence < 65` knife-edge. In the **stored** 2026-07-10 run, 01067's ~52 junk circles scored <65 → correctly rejected → only 24 rows survived and the doc looked fine. In the **temp-0 rerun**, the same junk circles scored ≥65 and/or came back with empty tags → ~43 sailed through as FPs → 6% precision. **The document didn't change; the model's scoring of identical junk crossed the threshold.** Proof it's the threshold and not the doc: `01064` (91% precision) is the *same* 2807×1985 resolution and *also* turns 100% of its 60 symbol candidates into low-confidence `unknown` junk — but on its run that junk all scored <65, so 87 of 88 rows were rejected and precision stayed high.
- **Resolution is NOT the discriminator** (a hypothesis I checked and discarded): 01064 (91%) and 01067 (6%) render at the identical 5 MP; 0446 (100%) and G-60 (38%) both render at 44 MP. Page resolution does not track precision.
- **Fix size / severity:** the outlier itself is not separately fixable — it is a symptom of items 2 and 4. Fixing those fixes this. **Severity: this single doc is what drags the mean from ~70% to 55%.**

### 2. Empty-tag symbol echoes (94 of 136 FPs) — ROOT-CAUSED — **two-part gap: weak detector filter + a validation blind spot**
- **Confirmed what they are:** detected circles with no legible tag nearby, returned by the LLM with an empty (or near-empty) tag and still emitted as register rows.
- **The `nearby.length === 0` check IS still firing** — it was not broken by any recent change — but it only discards symbols with *zero* nearby OCR. On dense sheets essentially every false circle has *some* neighbouring note/legend text, so the check filters almost nothing (≈60–74 of ~80 detected circles/page survive it). It is a no-op filter in practice.
- **The actual leak is in `validation.js`:** an empty tag sails through every gate. `validation.js:37` is `if (tag && !isAllowedTag(tag) && !["annotation","title_block","unknown"].includes(category))` — the leading `tag &&` means an **empty tag short-circuits to false and is never checked**. So a symbol row with `tag:""`, `category:"instrument"`, `confidence ≥ 65`, and any nearby OCR as "evidence" passes `invalid_tag_pattern` (empty), passes `low_confidence` (≥65), passes `missing_ocr_evidence` (has nearby text) → `ok:true` → lands in the register with a blank tag. There is no rule "reject a tag-bearing category (instrument/valve/equipment/pipeline) whose tag is empty."
- **Detector-noise vs real-but-unlabeled:** overwhelmingly **detector noise** — circles on letters, revision stamps, the "04" revision triangle, the Client approval stamp, notes numerals — not correctly-detected-but-unlabeled instruments. So this is primarily a detector-precision + validation-gap problem, not (yet) a "needs a manual-tag category" UI problem.
- **Fix size / severity:** the validation blind spot is a **small, scoped fix** (reject empty-tag rows for tag-bearing categories) and would remove most of the 94 directly. Tightening the detector/`nearby` gate is a **bigger** change. **Severity: HIGH — 69% of all false positives.**

### 3. Missed duplicates (41 of 136 FPs) — ROOT-CAUSED — **the IoU ≥ 0.45 rule is geometrically wrong for this duplicate class**
- Pulled every same-tag + same-category pair within a doc from stored results and computed their real IoU. The dominant real-duplicate class is **one physical element detected twice with structurally different box shapes**: once as a wide OCR **text-label** box and once as a square **symbol** box. Concrete pair for `007102.550.0.XX.001` (equipment): text box `(1511,53,329,105)` vs symbol box `(1570,66,99,98)` → **IoU = 0.26**. `007102.550.0.VA.001`: IoU **0.28**. `007102.550.0.PB.001`: IoU **0.16**. These are genuinely the same element, but a 329-px-wide text box and a 99-px square symbol box **cannot** reach IoU 0.45 — the geometry forbids it.
- So `duplicateMerge.js:35` fails not because tag/text similarity fails (those match) but because its hard `calculateIoU(...) >= iouThreshold` co-requirement is calibrated for same-shape near-dups (tile-overlap re-detections), not for text-box-vs-symbol-box dups, which are the common case here.
- Secondary: `similarity()` (line 42) is a naive position-wise char match, so any character shift scores near 0 — but that path isn't the blocker here since exact tags match; IoU is.
- **Fix size / severity:** **moderate, scoped** — e.g. for same-tag+same-category dups, replace the hard IoU floor with containment/centre-distance, or merge on identical tag alone within a page. Risk: must not over-merge genuinely distinct same-tag elements (e.g. a line label repeated along a run — seen on `50.0.AB.037` with IoU 0.0 at different positions). **Severity: MEDIUM — 30% of FPs.**

### 4. `low_confidence` bottleneck (327 of 746 rejections in the temp-0 run) — ROOT-CAUSED — **mostly correct junk-rejection, not the real recall killer; the CHANGELOG's earlier framing is misleading**
- **Threshold origin:** `confidence < 65` (`validation.js:40`), plus `confidence >= 85` for `pending_review` (line 45) and `confidence < 92` for `missing_ocr_evidence` (line 33). All three are **hardcoded magic numbers with no comment, no derivation, and no calibration test** — the only related test (`tests/validation.test.js:71`) just asserts conf=40 → `low_confidence`, i.e. pins the behavior, not the value. Inherited/guessed, never tuned against labeled data.
- **What the low_confidence rejections actually are** (deterministic reproduction over the stored run): of 247 `low_confidence` rejections, **207 come from `symbol_*` (junk-circle) candidates and only 40 from real textual candidates.** So the gate is overwhelmingly doing its job — killing detector junk. Calling it "the dominant cause of missing rows" conflates *correctly rejecting junk* with *losing real tags*. The real-tag loss to `low_confidence` is small.
- **Is there a clean separation?** Pooled dense-doc confidence histogram (real tags vs junk symbols):

  | conf | <25 | 25–44 | 45–54 | 55–64 | 65–74 | 75–84 | 85–100 |
  |---|---|---|---|---|---|---|---|
  | REAL tags | 0 | 7 | 6 | 4 | 28 | 40 | 91 |
  | JUNK symbols | 92 | 56 | 10 | 0 | 4 | 22 | 1 |

  Bimodal (junk peaks <45, real peaks ≥75) **but with a real overlap band (55–84)**. At the current 65 line: only **17/176 real tags** are wrongly rejected, while **27/185 junk symbols** wrongly pass. Because the LLM's confidence on junk is nondeterministic and sits *in that overlap band*, no single threshold cleanly separates them — and the number of junk crossing ≥65 swings run-to-run (that swing is exactly item 1). **Threshold-tuning alone cannot fix both precision and recall, and cannot fix the run-to-run instability.**
- **The bigger, cleaner recall loss is `invalid_tag_pattern`, not `low_confidence`:** 52 of 68 `invalid_tag_pattern` rejections are **real, correctly-OCR'd, high-confidence tags** (conf 82–95) thrown away because the `TAG_PATTERNS` regex (`validation.js:4-9`) doesn't accept Client's actual tag grammar — train suffixes (`007102.550.0.PB.001.A/B` = the condensate pumps, conf 95), slash-dual tags (`007102.470.0.EE.001/002`), and size-suffixed line numbers (`007102.550.0.DC.001.1"…`). These are rejected regardless of confidence and regardless of being obviously real. **This is the single cleanest recall win found** and is independent of the confidence threshold.
- **Fix size / severity:** widening the tag regex to Client grammar is a **small, high-value, low-risk fix** (recall). Re-calibrating the confidence threshold is a **trade-off dial, not a fix** — it cannot separate the overlap band. The true remaining recall gap (real tags that never became candidates at all — OCR fragmentation on the dense sheets) is **upstream of validation** and is a bigger, separate investigation. **Severity: recall is the weakest axis, but the confidence threshold is the wrong lever; the tag-regex and upstream candidate generation are the right ones.**

### Recommended order for a follow-up FIX task (cheapest-highest-value first)
1. **Empty-tag validation gate (item 2)** — reject empty-tag rows for tag-bearing categories. ~1 line of logic, removes most of 94 FPs, near-zero risk. *Precision.*
2. **Tag regex widened to Client grammar (item 4b)** — accept `.A/B` train suffixes, `/`-dual tags, size-suffixed lines. Small, recovers ~52 real tags, low risk. *Recall.*
3. **Duplicate-merge geometry (item 3)** — relax the IoU floor for same-tag+same-category dups (containment/centre-distance, or same-tag-per-page), guarding against over-merging repeated line labels. Moderate, removes ~41 FPs. *Precision.*
4. **Detector precision / `nearby` gate (items 1,2 upstream)** — make the symbol filter more than a zero-neighbour no-op (require a *tag-like* neighbour, or suppress circles inside notes/legend/title regions). Bigger change; the durable fix for the 01067-class instability. *Precision + stability.*
5. **Confidence threshold — do NOT retune in isolation.** Only revisit after 1–4; on its own it just moves the precision/recall trade-off and cannot fix the run-to-run swing. *(The upstream OCR/candidate-generation recall gap on dense sheets is a separate, larger investigation, not a threshold change.)*

**No code changed. All findings pending review before any fix task.**

---

## 2026-07-11 — Determinism fix (temperature 0) + final precision/recall readout across all 8 test documents

**This is the "does the pipeline actually work?" entry.** Part 1 pins down output variance as far as the model allows; Part 2 is a real, spot-checked quality readout across the whole test set. Read the verdict at the bottom.

### Part 1 — Determinism fix

**Change (`server/lib/openaiValidation.js`):** added `temperature: 0` to the OpenAI Responses API call. It was previously unset → the API defaults to 1.0 (maximum variance), which is what produced the 119/210/176 swing on identical input flagged earlier.

**5-run proof (same 190-candidate input for `DOC-01066_PID.pdf`, raw result counts):**
- Before (temperature unset / 1.0): **119, 210, 176** across three runs — range 91.
- After (temperature 0): **180, 174, 159, 166** (one run hit a transient `fetch failed` under 5-way concurrency) — range 21, ~4× tighter.

**5/5 identical was NOT achieved — this is a hard constraint, documented as the task allows:**
1. `temperature: 0` is accepted by the API and materially reduces variance, but does **not** make `gpt-5.4-mini` (a gpt-5.x model) bit-reproducible — these models retain nondeterminism from backend batching/MoE routing even at temperature 0.
2. The stronger lever, a fixed `seed`, is **rejected by the Responses API**: every call returned `Unknown parameter: 'seed'`. (That param was tried and removed; it is not available on this endpoint for this model.)
3. **The variance is the model, not our code** (Part 1 step 2 check): for OpenAI, each document's validation is a *single* request (`candidates.slice(0, 250)` → one `fetch`), so there is no batching/order/concurrency in the result-producing path to introduce nondeterminism on our side. The five numbers above are five independent single-request results. (The NVIDIA path does batch in groups of 8, but was not exercised here.)

**Consequence for measurement:** absolute row counts carry residual run-to-run variance (register-level: a repeat build of `01066` gave 21 rows one run, 33 another). Therefore the honest, stable metric is **precision/recall as rates** (proportions are stable even when the absolute count wobbles ±~10), not raw counts. Part 2 reports rates.

### Part 2 — Final quality readout (all 8 test documents, temperature 0)

**Method:** For each document, ran the real post-candidate pipeline end-to-end on the stored OCR candidates — `validateCandidatesWithOpenAI` (temp 0) → `validateExtractionResult` (with real `ocrResults`; `blankMetrics` passed null, verified faithful because blank-crop reasons fire **0 times** in 746 stored rejections) → `mergeDuplicateDetections` → `isRegisterReviewItem` filter → `mapReviewItemToLegacyRow`. This reproduces the exact register the UI shows, without re-running OCR (OCR is deterministic, so stored candidates are identical to a fresh run). Rows classified as true-positive ("clean": well-formed, unique tag) vs false-positive per the task's definition (empty-tag symbol echoes, malformed OCR fragments, duplicates). Clean rows spot-checked visually against the rendered pages.

**Precision table (FP = empty-tag + malformed + duplicate, per the task's noise definition):**

| Document | Register rows | True positives | False positives | Precision |
|---|---|---|---|---|
| ENI_…01066 (dense) | 21 | 16 | 5 | 76% |
| ENI_…01062 | 98 | 42 | 56 | 43% |
| ENI_…01065 | 63 | 49 | 14 | 78% |
| ENI_…01063 | 46 | 37 | 9 | 80% |
| ENI_…01067 | 49 | 3 | 46 | 6% |
| ENI_…01064 | 11 | 10 | 1 | 91% |
| ENI_…0446 | 8 | 8 | 0 | 100% |
| DOC-G60 | 8 | 3 | 5 | 38% |
| **TOTAL** | **304** | **168** | **136** | **55%** |

**Precision spot-check (visual, against rendered pages):** ~18 "clean" rows sampled across 01066, 01062, 0446, DOC-G60 — **all confirmed real, correctly-tagged P&ID elements** (equipment e.g. `FUEL GAS SUPER HEATER`/`007102.420.0.HT.002`; instrument/valve bubbles e.g. `150.0 ZI 331`, `100.0 PMV 331`, `100.0.RG.231`; line labels e.g. `007102.230.0.VF.016`). Combined with the Task-1 structural finding (0 fabrication — every result traces to a real OCR candidate), "clean" rows are a sound true-positive proxy. Note: some real tags on 01062 are mis-*categorized* (e.g. `100.0.RG.231` labelled `annotation` rather than valve) — counted as TP because the element and tag are real, but category accuracy is a separate, weaker dimension.

**False-positive composition (136 total):** 94 empty-tag (instrument-circle symbols the model returned with no tag and failed to reject — concentrated in 01062: 51 and 01067: 43), 41 duplicate (same tag emitted twice, not collapsed by `duplicateMerge.js` — the known near-dup gap), 1 malformed OCR fragment. So the FP problem is overwhelmingly **tagless symbol echoes + duplicates**, not fabrication.

**Recall / false negatives:** measured visually on the dense doc `01066` — one ~⅓-page region alone contains ~25-30 distinct real tags (`420.0.TIT.201`, `TIC.201`, `XY.201`, `HS.231`, `SDV.231`, `550.0.RB.001/002/003/009/015/017/018/019`, `007102.550.0.DC.009/013`, `FG.001`, `HT.001`, …), yet the **entire** page's register holds only 16 clean rows → end-to-end recall on this dense drawing is **~25-30%**. Root cause is concrete and matches Task 1: `validation.js` rejects a large share of real, correctly-OCR'd tags, dominated by `low_confidence` (327 of 746 stored rejections) and `invalid_tag_pattern` (80). Recall is far better on sparse/clean drawings but low on dense ones — it is the pipeline's weakest dimension and is a precision/recall trade-off currently tuned hard toward precision.

### VERDICT — does the pipeline work now?

- **Determinism:** substantially improved (temperature 0, ~4× tighter variance) but **not bit-stable** — a hard API/model limit, not a code bug. Report quality as rates, not counts.
- **Precision: 55% overall (168/304)**, but strongly bimodal: **76-100% on 5 of 8 documents**, collapsing to 6-43% on the three dominated by tagless-symbol echoes and duplicates (01067, 01062, DOC-G60). Zero fabricated content anywhere.
- **Recall: the weaker axis — ~25-30% on dense drawings**, better on sparse ones, bottlenecked by `validation.js` confidence-rejection of real tags.
- **Bottom line:** the pipeline reliably produces a *clean-majority* register on well-behaved drawings and never invents data, but two known, already-scoped issues (tagless-symbol echoes not being rejected; the near-duplicate merge gap) drag precision down on symbol-dense sheets, and aggressive confidence-based validation drags recall down on dense sheets. It is usable as a review-assist today (a reviewer approves/corrects real rows and deletes obvious empties/dups), but is not yet a hands-off extractor on dense drawings.

### Scope note
Per task instructions, did **not** fix the near-dup merge gap, tagless-symbol rejection, malformed-OCR candidates, NVIDIA loop, or methane enum sync — these remain the standing, separately-scoped follow-ups. Full test suite green throughout (`node --test tests/*.test.js` → 50/50).

---

## 2026-07-11 — Added methane assessment to Path B's validation schema (bulk "Run extraction" now produces real methane verdicts)

**Context:** Closes the methane schema gap confirmed in the original diagnosis: Path B's `validationSchema` had no methane fields, so `mapReviewItemToLegacyRow()` hardcoded `methaneRelevance: "Unclear"` / `methaneReasoning: ""` on every row from the bulk flow. Path A (the `/api/extract` handler behind "Rescan snapshots") already had real methane fields; this brings Path B to parity. Symbol detection, OCR, and the demo fallback were not touched.

### Fields added — `server/lib/openaiValidation.js`
- Added `methaneRelevance` and `methaneReasoning` to `validationSchema` (both in the strict-schema `required` array and `properties`). The `methaneRelevance` enum — `["Likely methane", "Possible methane", "Unclear", "Not methane indicated"]` — was copied **verbatim** from Path A's schema in `server/index.js` (line 155), not re-invented, so the two paths use identical categories. Added a code comment marking it as a deliberate copy.

### Prompt change — `server/lib/openaiValidation.js` (`buildValidationPrompt`)
- Added two rules asking the model to assess methane relevance per result, reusing Path A's exact criteria (server/index.js line 819): treat service/stream codes **PG, NG, FG, CG, MG, RG, SG, HC** as possible methane indicators but not rely on the code alone — use nearby notes/legends/equipment context — with "Unclear" when no evidence either way and "Not methane indicated" only for clearly non-methane service. Adapted only to Path B's text-only context (candidate text + nearbyText, since Path B's LLM call sees no page image), and kept Path A's "do not invent methane relevance" guardrail.

### Pass-through — `server/lib/pipeline.js`
- `processDocument()`'s `validated.push({...})` now carries `methaneRelevance`/`methaneReasoning` from the LLM result (with `"Unclear"`/`""` fallback) into the validated item, so the values survive the `mergeDuplicateDetections` pass (which spreads item fields) into `finalRows`.
- `mapReviewItemToLegacyRow()` now reads `row.methaneRelevance || "Unclear"` and `row.methaneReasoning || ""` instead of the hardcoded literals.
- Scope note: this is an **in-memory pass-through only** — I deliberately did *not* add columns to the `validated_extractions` table. Verified that the register (and its Methane Assessment panel) is populated solely from the fresh `/process` response's in-memory `result.rows`; there is no reload path that maps stored `validated_extractions` rows back into register rows (the page-change `/overlays` fetch feeds only canvas debug boxes, `src/main.tsx:456`). The whole register is already regenerated per extraction run, so persisting methane to the DB would never be read for the panel — adding columns would be dead schema. Flagged here in case a future "reload stored register without re-running" feature is added: that feature would need methane columns too.

### Verified live (real API call, `gpt-5.4-mini`)
Ran the modified `validateCandidatesWithOpenAI` against 25 real fuel-gas-relevant stored candidates from `DOC-01066_PID.pdf`, then mapped through `mapReviewItemToLegacyRow`:
- **24 of 25 results came back non-"Unclear"** — distribution `{ "Possible methane": 20, "Likely methane": 4, "Unclear": 1 }` — with genuine per-row reasoning, and the values passed through the mapping intact.

**Before → after (same row, `007102.420.0.HT.001` — the fuel gas pre-heater):**
| Field | Before (hardcoded) | After (real model output) |
|---|---|---|
| `methaneRelevance` | `"Unclear"` | `"Likely methane"` |
| `methaneReasoning` | `""` | `"The nearby text says FUEL GAS PRE-HEATER, indicating fuel gas service."` |

Other confirmed examples: `007102.420.0.HT.002` → "Likely methane" ("FUEL GAS SUPER HEATER"), `007102.420.0.VN.001` → "Likely methane" ("FUEL GAS K.O.DRUM"). These match the actual drawing (the fuel-gas train confirmed in earlier screenshots), so the verdicts are grounded, not guessed.

### Tests
Added 2 tests to `tests/pipeline.test.js` (pass-through of a real methane verdict; fallback to Unclear/empty when absent). Full suite: **50/50 passing** (`node --test tests/*.test.js`).

### Consistency-risk note (step 5) — flagged, not fixed
Path A and Path B now produce methane fields **independently from two separate definitions**, which is a real divergence risk over time:
- The enum is duplicated in two files (`server/index.js` Path A schema and `server/lib/openaiValidation.js` Path B schema). They are identical today (copied verbatim), but nothing enforces that — editing one enum won't update the other, and a strict-schema mismatch would only surface at runtime.
- The prompt *criteria* are shared in spirit (same service-code list) but worded separately and operate on different inputs (Path A: full page image + context PDFs; Path B: OCR candidate text + nearbyText only), so the two paths may drift in reasoning style/aggressiveness even with the same enum. Early sign already visible: Path B's model rated bare `VF`-coded tags "Possible methane" (VF isn't in the canonical PG/NG/FG/... list — the model extrapolated from context), so a row's methane verdict can now depend on which path produced it.
- **Suggested future consolidation task (not done now):** extract the shared methane enum + criteria into one module both paths import, so they can't diverge. Logging here per instructions; no fix applied.

### Follow-ups
- The `VF`-as-"Possible methane" extrapolation above is worth a human check — it may be correct (context-driven) or slightly over-eager; the "Possible" (not "Likely") hedge is at least appropriately cautious.

---

## 2026-07-11 — Verification: did the candidate-cap fix actually improve extraction quality? (no code changed)

**Context:** Follow-up to the cap-fix entry below. That fix mechanically confirmed 190/190 candidates are now sent instead of ≤160, but the re-test result count was 210 (not the ~119 baseline, nor the ~149 the fix alone would predict). This entry traces what those extra results actually *are* and whether real quality improved. No code was changed (per task scope: only change code if a NVIDIA batch-duplication bug were found — none was; see below).

**Method:** Re-ran the fixed `validateCandidatesWithOpenAI` against the 190 real stored candidates for `DOC-01066_PID.pdf` (`doc-1781362288642-ff0sscrw`), teeing the raw OpenAI response to disk so every returned result could be traced by its echoed `id` back to an input candidate. Compared candidate→result coverage against the stored 2026-07-10 baseline (`ai_extraction_results` = 119, `validated_extractions` = 118 for this doc). Ran the real `mergeDuplicateDetections` over the results. Visually spot-checked recovered items by cropping the actual rendered page (`data/renders/doc-1781362288642-ff0sscrw/pages/page-1.png`, 2807×1985) at each item's authoritative candidate bbox. Live OpenAI call, `gpt-5.4-mini`, ~134s.

### Finding 1 — The overcount did NOT reproduce; result count is run-to-run nondeterministic
Same 190 candidates, same code, same model, three runs: **119** (original — but 160-capped, not comparable), **210** (first verify run, an overcount of +20), **176** (this trace run, an *undercount* of −14). The 210 overcount was not reproducible. This is the single most important correction to the prior entry: the model does not hold a strict 1:1 candidate→result mapping, and the deviation varies in *both directions* between identical runs. The previously-reported 119 was almost certainly a conflation of (now-fixed) cap truncation *and* this same nondeterministic variance — the cap fix separates those, but the variance itself is a model property, not a code bug, and is now surfaced by the `candidatesUndercount`/`candidatesOvercount` logging added in the previous entry.

### Finding 2 — Zero fabrication; every result traces to a real OCR-derived candidate
Of the 176 results this run: **176 one-to-one, 0 candidates producing multiple results, 0 untraceable (no result carried an `id` absent from the 190 inputs).** No result violated the "don't invent text absent from the candidate" instruction. This holds structurally too: `candidates.js` builds candidate text only from OCR + symbol detection, so the model has no channel to inject page-absent text. (The N/A-for-this-run NVIDIA batch-duplication check: this was an OpenAI single-request run, so no cross-batch duplication is possible here; the NVIDIA batching loop was **not** exercised and remains unverified live — no `NVIDIA_API_KEY` configured. No batching bug found in code read, so no code changed.)

### Finding 3 — Coverage is a strict superset of the baseline: +58 recovered, 0 lost
Comparing candidate IDs that produced a result: **58 candidates got a result this run that had none in the 118-row baseline; 0 baseline candidates were lost.** So the fix strictly expands coverage (118 → 176 raw → 174 merged) with no regressions.

### Finding 4 — Of the 58 recovered, majority are genuine, but ~⅓ is noise the higher cap now surfaces
Hand-classified all 58 recovered results:
- **~40 genuine, well-formed P&ID tags** — real valve/line/equipment labels, e.g. `007102.230.0.VF.007`…`.018`, `007102.420.0.FG.001`…`.006`, `007102.550.0.DC.009`…`.014`, `420.0.RB.001/007/009/020/025`, `230.0.RB.012/020/265`, `550.0.RB.014/015/016/022`, `007102.420.0.HT.001/002`.
- **~11 empty-tag rows** — instrument-circle symbol candidates echoed back as `unknown`/`instrument`/`title_block` with blank tags and "nearbyText is notes text only" evidence. Low value; expected to be flagged `needs_attention` or rejected downstream by `validation.js`.
- **~7 malformed / doubled / duplicate-OCR fragments** — e.g. `420.0.RB.002420.0.RB.011420.0.RB.012` (candidate `cand-ocr-…-tile-1-1-111`, doubled OCR run-together), `420.0.RB.013420.0.RB.014`, `0.RA.003` (truncated).

### Finding 5 — Near-duplicate rows survive merge; merge is collapsing genuine dupes, not masking noise
`mergeDuplicateDetections` collapsed only **2** of 176 (→174 final): tags `007102.230.0.VF.016.50(2).AS1.N` and `230.0.RA.003` — both genuine duplicates, so merge is working for the *right* reason (not hiding invented/split content). But several recovered tags appear multiple times across *different* candidate IDs (different OCR boxes of the same physical label) and do **not** merge because their OCR text differs slightly (<88% similarity) or bbox IoU <0.45: `007102.230.0.VF.016…` ×3, `420.0.RB.002420.0.RB.011…` ×3, `007102.420.0.FG.005…` ×2, `230.0.RA.003` ×2, `420.0.RB.013420.0.RB.014` ×2. These become separate near-duplicate rows. This is a pre-existing OCR-quality + merge-threshold issue, **not caused by the cap fix** — but the higher cap surfaces more of these near-dup candidates, so it's more visible now.

### Finding 6 — Visual spot-check: 3/3 recovered items are real drawing elements
Cropped the page at authoritative candidate bboxes: `007102.550.0.DC.014. 50(2").AS1.N` (real vertical line label ✓), `007102.230.0.VF.016. 50(2").AS1.N` (real pipe line label with flow arrow, beside "AIR INTAKE DUCTING"/"EXHAUST GAS" ✓), `420.0.RB.007` (real valve tag in a bubble beside a valve symbol, directly above `420.0.RB.019` ✓ — this one came from an `instrument_circle` symbol candidate, correctly tagged from nearbyText, confirming symbol→tag grounding works and isn't fabrication). No fabricated element found.

### Finding 7 — The 14 undercount drops are real content, not junk filtering
The 14 candidates the model returned no result for this run are mostly high-confidence, real-looking tags (`230.0.RB.265`, `420.0.RB.018`, `550.0.RB.021`, `230.0.RA.003`, `007102.420.0.FG.007`, `420.0.RB.007` — conf 92–99). So the undercount is the model silently dropping genuine content, not correctly rejecting noise. (Because the count is nondeterministic, these specific tags *were* recovered in the 210-result run — which is exactly why the drop is invisible without the new per-run logging.)

### VERDICT — (b): more correct rows recovered, plus new noise/duplication that needs a separate fix
The cap fix is a real recall improvement: strict superset of baseline coverage (+58, 0 regressions), ~40 genuine tags recovered and visually confirmed, zero fabrication. **But** it is not a clean win: it also surfaces ~11 empty-tag symbol echoes, ~7 malformed doubled-OCR fragments, and a batch of near-duplicate valve labels that `duplicateMerge.js` doesn't collapse. Explicit split for this run: **~40 previously-missing-now-recovered genuine rows vs ~18 new noise/duplicate rows** (of 58 recovered). Net positive for extraction quality, but the noise is a distinct, pre-existing OCR/merge problem the higher cap makes louder — it should not be attributed to the LLM "getting better," and it warrants its own follow-up.

### New follow-ups this surfaced
1. **Result-count nondeterminism is real and bidirectional** (210 vs 176 on identical input). Consider whether the pipeline should assert/inspect the `candidatesUndercount`/`candidatesOvercount` logs it now writes — e.g. surface a reviewer warning when a run drops >N high-confidence candidates — since any single run silently loses real tags that a re-run would catch.
2. **Near-duplicate merge gap:** `duplicateMerge.js` thresholds (0.88 text similarity AND 0.45 bbox IoU) miss same-label rows whose OCR text differs slightly across tiles. Worth a separate look, now more impactful under the higher cap.
3. **Malformed doubled-OCR candidates** (`420.0.RB.002420.0.RB.011…`) are reaching the register — a candidate-generation/OCR-cleanup issue, separate from validation.
4. **NVIDIA batching loop remains unverified live** (no key). The multi-round-trip change from the previous entry has not been exercised against the real NVIDIA API.

---

## 2026-07-11 — Fixed the candidate validation cap bottleneck (Path B), with logging so it can't silently regress

**Context:** Follow-up to the same-day diagnosis entry below (item 2). Fixing only the candidate-cap bottleneck in this pass — symbol detection, OCR, the demo fallback, and the methane schema gap are separate, already-scoped follow-ups and were not touched.

### Checked for a legitimate reason behind the old 160/32 defaults before changing them
`git log -p --all -- server/lib/openaiValidation.js` shows the file was introduced in a single commit (`fb76ff8`, message: "OCR val + NVIDIA agent + local LLM") with `maxCandidates = 160` and `maxCandidates = 32` already present — no comment, no test, no commit-message rationale referencing cost, latency, or a model context limit. Also estimated real request/response size using the actual 190 stored candidates for the densest test document (`DOC-01066_PID.pdf`): serialized candidate JSON ≈ 125,680 characters (≈31,400 tokens) and an estimated ≈92,150-character (≈23,000-token) response for 190 result objects — well within modern model limits, and no evidence either number was ever tuned against a real constraint. Concluded: no legitimate reason found; proceeded to fix per the task instructions.

### Fixed: `server/lib/openaiValidation.js`
- Added `DEFAULT_MAX_CANDIDATES = 250` (up from 160 for OpenAI), chosen with headroom above `candidates.js`'s own 220-per-page cap (`MAX_CANDIDATES`) so that cap — not this one — is now the sole, single-source-of-truth ceiling on how many candidates are ever considered.
- **NVIDIA:** confirmed via code read (not guessed) that `validateCandidatesWithNvidia`'s batching loop (`chunkCandidates(selected, 8)` + `for (const batch of batches)`) already correctly processes every batch it's given, including single-candidate retry-on-timeout — the bug was entirely upstream: `validateCandidatesWithAI` forced `Math.min(maxCandidates, 32)` before batching ever began (line 14, now removed), so NVIDIA only ever saw the first 32 candidates in rank order, batched into 4 groups of 8, and never got a 5th+ round-trip. Removed the artificial 32-candidate pre-slice; NVIDIA now batches through the *entire* selected set (same 250-candidate ceiling as OpenAI) in groups of 8, exactly as the task asked ("multiple round-trips... rather than dropping everything past 32"). Caveat: this does mean more sequential NVIDIA round-trips on dense documents (e.g. ~24 batches for 190 candidates vs. 4 before) — each with its own 45s timeout/retry budget — so NVIDIA-provider extraction on dense drawings will take longer wall-clock than before; no evidence was found that this was an intentional trade-off either, but flagging it as a real latency consequence of the fix.
- Added `candidatesSent`, `candidatesDroppedByCap`, `candidatesUndercount`, and `candidatesOvercount` to both `validateCandidatesWithOpenAI`'s and `validateCandidatesWithNvidia`'s return values, so every caller can see exactly what happened to every candidate, not just how many came back.

### Added: `server/lib/pipeline.js` instrumentation
- `candidate_generation` log now includes `candidatesGenerated` in its structured `details` (previously only in the free-text message).
- `openai_response` log now includes `candidatesGenerated`, `candidatesSentToLlm`, `candidatesValidatedReturned`, and `candidatesDroppedByCap` — all written to the existing `processing_logs` table (queryable in the DB; this table isn't currently read by any UI panel — confirmed no existing endpoint or frontend code reads it — but it's no longer console-output-only, satisfying the "not just console output" requirement).
- Two new log stages, both `"warn"` level, firing only when the condition occurs:
  - `candidate_validation_cap` — logs the exact count dropped before validation because they exceeded the batch cap.
  - `candidate_validation_undercount` — logs when the model returned fewer results than it was given.
  - `candidate_validation_overcount` (added after the verification run below surfaced this case) — logs when the model returned *more* results than it was given.

### Verified with a live test run (real API call, real stored candidates — not a rerun of OCR/rendering, which are unchanged code)
Loaded the actual 190 candidates already stored in `data/extractiq.sqlite` for `DOC-01066_PID.pdf` (the densest test document) and called the fixed `validateCandidatesWithOpenAI` directly with the real configured `OPENAI_API_KEY` and `gpt-5.4-mini`:

| Metric | Before (2026-07-10 baseline, from DB) | After (this fix, live run) |
|---|---|---|
| Candidates generated | 190 | 190 |
| Candidates sent to LLM | ≤160 (hard-capped, exact pre-call count was never logged) | **190 (all of them, 0 dropped by cap)** |
| Results returned | 119 | 210 |

The cap-truncation bug is fixed and confirmed: 190/190 candidates were sent, `candidatesDroppedByCap: 0`. However, the result count moved in the *opposite* direction from the original 190→119 shortfall — this run returned 210 results for 190 candidates (an overcount, not an undercount), directly motivating the `candidatesOvercount` field added above. This is real evidence the model does not reliably keep a strict one-result-per-candidate mapping in either direction, independent of the cap; the previous 119 figure was very likely a mix of the (now-fixed) cap truncation *and* this same run-to-run model variability, and the two can no longer be conflated now that both are logged separately. Extra results are expected to be absorbed by the existing `duplicateMerge.js` dedup pass downstream (same-page/category/tag-or-text-similarity/bbox-IoU merge), but this wasn't separately re-verified end-to-end through `processDocument()` in this pass — see follow-ups.

### Tests
Added `tests/openaiValidation.test.js` (6 tests, all passing): confirms all candidates are sent under the new 250 default (previously would have silently truncated at 160), confirms the cap still applies and is reported once truly exceeded (300 candidates → 250 sent, 50 dropped, reported), confirms `candidatesUndercount`/`candidatesOvercount` are computed correctly in both directions, and confirms NVIDIA now loops through 5 batches of 8 for 40 candidates instead of stopping after 4 (32/8). Full suite: `node --test tests/*.test.js` — **48/48 passing** (44 pre-existing + 4 new, one of which was extended to 6 assertions across 2 tests after the overcount finding).

### Follow-ups / not done in this pass
- `candidatesOvercount` is now logged but not otherwise handled — worth confirming with a full `processDocument()` run (not just the validation stage in isolation) that `duplicateMerge.js` actually absorbs the extra 20 results seen in the verification run, rather than producing 20 spurious extra register rows.
- No `max_output_tokens` is set on the OpenAI Responses API request; this fix didn't add one because there's no evidence of truncation (the run returned *more*, not fewer, tokens' worth of results) — but if a future run reproduces an undercount, that's the next thing to check.
- NVIDIA's new higher round-trip count on dense documents is unverified for real-world latency/timeout behavior (no `NVIDIA_API_KEY` was configured in this environment to test live) — worth a live check before relying on NVIDIA for dense drawings.

---

## 2026-07-11 — Diagnosis: why Path B is producing worse-than-expected results (no fixes applied)

**Context:** User asked for a root-cause investigation of Path B (OCR-first pipeline) quality, against 5 specific hypotheses, verified with live test runs where possible rather than code-reading alone. This is a diagnosis-only entry — nothing below was fixed; all fixes are pending user review/prioritization.

**Method:** Ran `server/scripts/detect_symbols.py` and `server/scripts/paddle_ocr.py` directly (via `.venv-ocr`) against real page/tile renders already on disk in `data/renders/*` (artifacts from the 8-document test pass logged 2026-07-10). Queried `data/extractiq.sqlite` directly (read-only) for actual per-document candidate/validation/row counts. No code was changed; no new OpenAI/NVIDIA API calls were made (all live-model-facing findings are from static analysis of `openaiValidation.js`, not fresh spend).

### 1. Symbol detection coverage — PARTIALLY CONFIRMED — **MAJOR**
`server/scripts/detect_symbols.py` has exactly two detectors: `detect_instrument_circles()` (Hough-circle transform, line 25) and `detect_valve_like_symbols()` (contour/`approxPolyDP` polygon detector, line 61, generic type `valve_or_inline_symbol`) — the original belief ("Hough-circle only") undersold it slightly; there is a second, weaker generic-shape detector. Live run against all 8 real page renders:
- `instrument_circle` hit its 80-per-page cap (`[:80]` slice, line 58) on 5 of 8 documents — real circles beyond 80 are silently dropped, no log.
- `valve_or_inline_symbol` fired on only 2 of 8 documents, 4 detections each — the contour filters (area 20–2200px scaled, 3–6 vertex approx, aspect ratio 0.35–3.2) are narrow and appear to miss most real valve line-art.
- **Zero dedicated detection code exists for pumps, tanks, compressors, or heat exchangers** — they rely entirely on OCR text matching `EQUIPMENT_PATTERN` in `candidates.js`, not shape. Unlabeled or distantly-labeled equipment icons have no path into the register at all.
- Compounding this: `candidates.js`'s `symbolCandidates()` (line 180) discards any detected symbol with zero nearby OCR text (`nearby.length === 0 → continue`, line 186) — so even a correctly detected shape produces nothing without a legible tag close by.

### 2. Candidate cap — NOT CONFIRMED as hypothesized — found a more severe related bug — **MODERATE–MAJOR**
The 220 cap in `candidates.js` (`MAX_CANDIDATES`, line 8) is **not currently being hit**: real per-document candidate counts from the DB (`extraction_candidates` table) across all 8 test docs range 13–190, with the densest document (`DOC-01066_PID.pdf`) at 190/220 (86% of ceiling — worth watching, not yet broken).
However, found a **separate, tighter, always-active cap** that the original hypothesis didn't name: `openaiValidation.js:11` defaults `maxCandidates = 160` for OpenAI, and line 14 hard-floors NVIDIA to `Math.min(maxCandidates, 32)` regardless of input — and `pipeline.js`'s call site (line 81) never overrides this default. Cross-referencing DB tables for the densest doc: 190 candidates generated → only **119 came back from `ai_extraction_results`** — a 37% loss with **no log anywhere of how many candidates were selected/sent vs. how many the model actually returned** (`pipeline.js`'s log line only reports `results.length`, never the pre-call `selected.length`). Root mechanism of the 190→119 drop (code-level 160-cap vs. the model silently returning fewer results than supplied) could not be fully separated without an instrumented live rerun; flagging both as real, unlogged loss points. NVIDIA's 32-candidate ceiling is especially severe if that provider is used on any but the sparsest drawings.

### 3. OCR reliability (PaddleOCR / ONNX / Apple Silicon) — NOT CONFIRMED as broken — **MINOR / largely a non-issue**
`server/scripts/onnx-models/{det,rec,cls}.onnx` are present on disk. Verified live (not just by reading code) that `paddleocr==2.7.3`'s `use_onnx=True`/`det_model_dir=...` kwargs are genuinely functional — read the installed package source (`PaddleOCR.__init__` merges `**kwargs` into `params`, and `if not params.use_onnx: maybe_download(...)` is skipped when true) and successfully constructed `PaddleOCR(use_onnx=True, ...)` directly with no error. Ran a real OCR pass against a tile from `DOC-01066_PID.pdf` on this machine (arm64 macOS 26.3.1): 205 text results in 5.5s, confidence mostly 0.9–1.0, text matching what's visible in the actual drawing (`007102.420.0.HT.001`, `FUEL GAS PRE-HEATER`). No crash, no stderr output. **The ONNX cross-platform fix has already been applied and is working** — this hypothesis appears to be pre-resolved, not a current contributor.
Secondary observations (not part of the original hypothesis, low severity): tiles are OCR'd sequentially in a `for` loop (`pipeline.js` lines 50-60), not in parallel, so per-page OCR wall-clock scales linearly with tile count at ~5.5s/tile; and there is no logging of OCR miss/coverage stats (expected vs. actual box counts, confidence distribution) — a systematic OCR miss on a given drawing region would currently be invisible.

### 4. Demo fallback safety — CONFIRMED — **MODERATE**, and reachable from a live feature (not dead code)
`server/index.js` lines 406-413: `/api/extract` returns `buildDemoExtraction()` canned rows on a normal HTTP 200 whenever `OPENAI_API_KEY` is falsy — no error, no exception, just `mode: "Demo fallback"` in the JSON body. The frontend does read this (`src/main.tsx:238` state, `:346` `isLiveAiMode`, mode-chip rendered `:1817-1821` as "Live extraction" vs. "Demo mode" with a different icon) — so it is not fully invisible — but it's a small chip, not a blocking warning, and demo rows are schema-identical to real rows (plausible tags, evidence text, bounding boxes), making misattribution easy for anyone not watching that specific chip.
New finding beyond the original ask: `/api/extract` (Path A) is **not legacy/unused code** — `runSnapshotBatchRescan()` (the "Rescan snapshots" button, `src/main.tsx:606-664`) and the non-library ad-hoc upload branch of `runExtraction()` (`src/main.tsx:561-604`) both call it today. So this silent-fallback risk is live and reachable from a currently-used feature, not just a hypothetical.
Path B's own no-key behavior is different and safer by comparison: `resolveAiSelection()` (`server/index.js:470-495`) reports `mode: "OCR only"`, and `pipeline.js` just `continue`s past AI validation with a `"warn"`-level processing-log entry — yielding 0 rows rather than fabricated ones.

### 5. Methane schema gap — CONFIRMED exactly as hypothesized, with one nuance — **MODERATE** (feature-completeness gap, not a crash/correctness bug)
`server/lib/openaiValidation.js`'s `validationSchema` (lines 219-272, `required` array at 229-243) has no `methaneRelevance`/`methaneReasoning` fields — Path B's LLM call is never asked for them. `server/lib/pipeline.js:210-211` hardcodes `methaneRelevance: "Unclear"`, `methaneReasoning: ""` on every row unconditionally. This fully explains the empty Methane Assessment panel for the primary bulk "Run extraction" flow.
Nuance found while tracing item 4: Path A's schema (`server/index.js`, used by `extractWithOpenAI()`/`buildDemoExtraction()`) *does* define real `methaneRelevance`/`methaneReasoning` fields with actual enum values and reasoning text — and Path A is the same code path behind the "Rescan snapshots" feature (item 4). So, in principle, rows added via snapshot rescan could carry a real methane verdict from the model, while rows from the main bulk pass never will unless Path B's schema is extended to match.

### Summary ranking (most to least likely to be "why results are worse than expected")
1. **Symbol detection coverage (item 1)** — real, unlabeled-equipment blind spot; likely the single biggest driver of missed rows on dense drawings.
2. **Candidate validation cap (item 2, the 160/32 default)** — confirmed real and unlogged; likely a meaningful contributor on dense/multi-page documents, worse for NVIDIA.
3. **Demo fallback safety (item 4)** — not currently active in tested runs (key is configured), but a real correctness/trust risk if it ever silently triggers.
4. **Methane schema gap (item 5)** — confirmed, but a feature-completeness gap rather than a driver of "fewer/wrong rows."
5. **OCR reliability (item 3)** — appears already fixed; not a current contributor.

**No fixes applied.** Pending review before deciding what to change.

---

## 2026-07-11 — Added model/extraction architecture doc

**Context:** User asked for a markdown file explaining the model architecture used in the project, in detail.

### Added: `docs/MODEL_ARCHITECTURE.md`
- Documents both extraction paths found in the codebase: **Path B**, the OCR-first pipeline (`server/lib/pipeline.js → processDocument()`, hit by `POST /api/documents/:id/process`) that the live UI actually uses — PaddleOCR + OpenCV symbol detection + regex-based candidate generation, with a single text-only LLM call (`server/lib/openaiValidation.js`, OpenAI Responses API or NVIDIA NIM) used purely as a classifier/validator over OCR text, followed by two independent deterministic gates (`validation.js`, `duplicateMerge.js`) — and **Path A**, the older full-page vision extraction (`POST /api/extract` → `extractWithOpenAI()`) that sends whole page images straight to an OpenAI vision model and also silently powers the no-API-key demo fallback.
- Called out as a known architectural gap (cross-referenced from the prior conversation's code review): Path B's `validationSchema` has no `methaneRelevance`/`methaneReasoning` fields at all, which is why `mapReviewItemToLegacyRow()` hardcodes those fields to `"Unclear"`/`""` on every row — not yet fixed, just documented here for reference.
- No code changed; documentation only.

---

## 2026-07-10 — Two more real bugs found and fixed while testing all 8 P&ID drawings; full test tally

**Context:** User manually tested `DOC-01064_PID.pdf` and got 0 rows. Investigated, then tested all remaining documents in `P&ID Files/` to get full coverage.

### Fixed: `needs_attention` rows were completely hidden from the register
- **`server/lib/pipeline.js`** — `isRegisterReviewItem()` only allowed `pending_review`, `approved`, `corrected` statuses through to the UI register; `needs_attention` (assigned whenever the AI itself flags `needsReview: true`, or when rule-based validation fails but still returns usable data) was silently dropped. Added `needs_attention` to the allowed set. This is why `DOC-01064_PID.pdf` showed 0 rows despite the pipeline internally producing 88 validated candidates — all 88 happened to land on `needs_attention` (80 with a genuine `rejectedReason` from rule validation, correctly still excluded; 8 with no rejection reason that were being wrongly hidden). Verified the fix against already-stored data (no extra OpenAI spend needed): those 8 rows are legitimate borderline content — low-confidence tags, note references, a title-block field — exactly what a reviewer should see and adjudicate, not have hidden.

### Fixed: LLM-echoed `documentId`/`pageNumber` could corrupt inserts, crashing extraction
- **`server/lib/pipeline.js`** — `insertAiResult(db, { ...result, id: aiId, candidateId: result.id, raw: result })` spread the AI's own JSON response directly into the DB insert, including `documentId` and `pageNumber` fields the LLM is asked to echo back in its structured output (per the JSON schema in `server/lib/openaiValidation.js`). If the model ever returns a malformed or empty `documentId` for a candidate, the insert violates the `ai_extraction_results.document_id` foreign key and the whole extraction crashes with `SqliteError: FOREIGN KEY constraint failed`. This is exactly what broke `DOC-0446_PID.pdf` (55 candidates generated fine, crashed on AI-result insert). Fixed by explicitly overriding `documentId` and `pageNumber` with the trusted, already-known values (the `documentId` function parameter and `page.pageNumber`) after the spread, so the LLM's echoed copies can never override reality — the same pattern the `validated.push(...)` block a few lines down was already correctly using. General lesson: never trust an LLM to faithfully echo back structural/ID fields; only trust it for the interpretive content it was actually asked to produce.
- Verified via `node --test tests/*.test.js` after each fix — 43/43 passing throughout.

### Full test tally — all 8 documents in `P&ID Files/`, OpenAI provider (`Standard: gpt-5.4-mini`)

| Document | Rows | Notes |
|---|---|---|
| `DOC-G60 - EFFLUENT HOLDING TANKS P&I.D_.pdf` | 6 | Tested earlier via browser UI; all `pending_review` |
| `DOC-01062_PID.pdf` | 50 | |
| `DOC-01063_PID.pdf` | 50 | This is the document whose leftover DB rows caused the original candidate-ID collision bug (pre-dates this session) |
| `DOC-01064_PID.pdf` | 8 | Was 0 before the `needs_attention` fix — see above |
| `DOC-01065_PID.pdf` | 40 | |
| `DOC-01066_PID.pdf` | 122 | Largest result set — densest drawing |
| `DOC-01067_PID.pdf` | 21 | |
| `DOC-0446_PID.pdf` | 16 | Crashed with FK error on first attempt — see above; succeeded after fix |

**Quality spot-check:** Sampled 3–5 extracted rows per document. All tags follow the real dotted-decimal engineering convention visible in the drawings themselves (e.g. `RA`/`RB`/`RC`/`RG`/`RZ` = valve series, `HT` = heat exchanger, `PM`/`PG`/`HV`/`SH` = instrument codes), categories (Valve/Equipment/Instrument/Annotation) are sensible, confidence scores mostly 84–99%, and evidence text is genuinely nearby OCR content rather than garbled or hallucinated output. No signs of fabricated data across any of the 8 documents.

**Not tested:** NVIDIA provider on these 7 new documents (already known broken per the earlier entry — no point re-testing until that's fixed).

---

## 2026-07-10 — Fixed candidate-ID collisions across documents; verified OpenAI end-to-end; found NVIDIA validation is broken

**Context:** With the ONNX fix in place, ran a full live extraction through the browser to test both configured AI providers (OpenAI and NVIDIA — both have API keys in `.env`).

### Fixed
- **`server/lib/candidates.js`** — Every candidate-ID template except `singleOcrCandidates`'s primary path was missing the document ID, so IDs like `cand-line-1-19`, `cand-stack-1-9`, `cand-symbol-shape-3`, and `cand-region-1-title` could collide between *different* documents that both render as "page 1" (true of nearly every single-page P&ID). This surfaced as `UNIQUE constraint failed: extraction_candidates.id` / `SQLITE_CONSTRAINT_PRIMARYKEY`, because a leftover document from before this session (`doc-1781362288641-6hpo9h7w`) already held rows at those exact IDs. Fixed all four generators (`groupedLineCandidates`, `stackedTagCandidates`, `symbolCandidates`, `makeRegionCandidate`) plus hardened `singleOcrCandidates`'s fallback path to always embed the document ID in the generated `id`. No data was deleted — old rows are untouched; new IDs simply can't collide with them anymore.
- Verified via `node --test tests/*.test.js` after each edit — 43/43 passing throughout.

### Verified working end-to-end (OpenAI provider)
Ran a full live extraction via the browser UI on `DOC-G60 - EFFLUENT HOLDING TANKS P&I.D_.pdf` with `Standard: gpt-5.4-mini`: preprocess → ONNX-accelerated OCR → symbol detection → candidate generation → OpenAI validation (first pass + audit pass) → dedup → register. Produced **6 real, correct rows** — e.g. tag `HV04A`, category `equipment`, confidence `High`, evidence text `0.37 / HV04A / HYFLOW` matching the actual drawing content, with bounding boxes correctly overlaid on the canvas and full Review Inspector detail (why-extracted reasoning, export fields, methane assessment). This is the first time this pipeline has completed successfully end-to-end in this project's history on this machine.

### Found, not fixed: NVIDIA provider produces zero results
Testing the NVIDIA path (via direct `POST /api/documents/:id/process` with `{"aiProvider":"nvidia"}`, since browser UI clicks weren't reliably reaching the server through the automation tool used — a tooling limitation, not an app bug) returned `mode: "NVIDIA NIM"`, `rows count: 0`, `warnings: []`, no server-side errors logged. Checked the database directly: **13 candidates were generated** (OCR/candidate-generation stage is provider-agnostic and worked fine), but **0 rows landed in `ai_extraction_results`** — meaning `validateCandidatesWithNvidia`/`requestNvidiaChatCompletion` in `server/lib/openaiValidation.js` is failing to produce any usable result, silently, for every candidate. Root cause not yet investigated (could be a bad model/endpoint response shape, an API error being swallowed, or the NVIDIA key/model config itself) — flagged here for follow-up rather than debugged further, since this is a distinct issue from everything else in this session.

---

## 2026-07-09 — Fixed PaddleOCR slowness: switched inference to ONNX Runtime

**Context:** Following the py-spy profiling finding (PaddlePaddle's CPU kernels aren't well-optimized on Apple Silicon), the user directed a specific fix: keep PaddleOCR's own detection/recognition/classification models, but run them through ONNX Runtime instead of `paddle.inference`'s native engine — since `onnxruntime` ships genuinely optimized kernels for Windows/macOS/Linux, x86/arm64, all from one `pip install onnxruntime` with no compilation. Prototyped standalone first per the user's request ("try it and tell me if it works then only we will make the changes"); once confirmed, wired it into the real pipeline.

### Added
- **`server/scripts/onnx-models/det.onnx`** (2.4M), **`rec.onnx`** (7.6M), **`cls.onnx`** (571K) — the project's existing PP-OCRv3 detection, PP-OCRv4 recognition, and mobile classification models, converted from the cached PaddlePaddle `.pdmodel`/`.pdiparams` format to ONNX via `paddle2onnx` (CLI: `paddle2onnx --model_dir <cached model dir> --model_filename inference.pdmodel --params_filename inference.pdiparams --save_file <name>.onnx --opset_version 11|14`; det model auto-bumped to opset 14 due to a `hard_swish` op requirement). These are the same models already in use — only the file format and inference engine changed, not the model weights themselves. Bundling them in the repo means the ONNX path no longer depends on `~/.paddleocr`'s cache location at all, which is also a portability win (no per-machine cache-path assumptions).
- `onnxruntime==1.27.0` and `paddle2onnx==1.3.1` added to `server/scripts/ocr-requirements.txt`. Note: `paddle2onnx` 2.1.0 (latest) requires `paddlepaddle>=3.0.0.dev`, incompatible with the pinned `paddlepaddle==2.6.2` — used `paddle2onnx==1.3.1` instead, which supports Paddle 2.x. `paddle2onnx` itself is only needed if regenerating the `.onnx` files from scratch; `onnxruntime` is the actual runtime dependency.

### Changed
- **`server/scripts/paddle_ocr.py`** — `PaddleOCR(...)` construction now passes `use_onnx=True` with `det_model_dir`/`rec_model_dir`/`cls_model_dir` pointing at the bundled `.onnx` files (resolved via `pathlib.Path(__file__).resolve().parent`, so it's OS-path-safe on Windows/macOS/Linux alike) — but **only when all three `.onnx` files exist on disk**; if they're missing for any reason, it falls back to the original native-Paddle construction unchanged, so this degrades gracefully rather than hard-failing on a machine that hasn't received the bundled model files yet.
- **`server/lib/ocr.js`** — OCR subprocess timeout reverted `600000` → `60000` (10min → 1min) now that ONNX makes each call take low single-digit seconds; 60s leaves generous margin without reintroducing a multi-minute stall on failure.

### Verified (this machine only — macOS arm64)
- Direct script invocation: `paddle_ocr.py` on the same 1150×440px test tile completed in **5.2s total wall time** (Python startup + model init ~1.1s + `ocr()` call ~0.6s) and returned correct, high-confidence (0.88–0.99) OCR results for real P&ID title-block text (drawing number, wellhead rating, design pressure/temperature, etc.) — versus never completing in 5-7+ CPU-minutes before.

### Not yet verified — needs real testing before considering this "done" cross-platform
- **Windows and Linux timing** — not measured on this session; per the original recommendation, ONNX Runtime *should* be fast everywhere (Microsoft ships optimized kernels for all four win/mac/linux × x86/arm64 combos), but one community report noted ONNX-CPU being slower than native Paddle-CPU in some specific configs. Needs an actual timed run on Windows x86_64 and Linux x86_64 hardware/CI, not assumed.
- **Accuracy vs. the pre-existing native-Paddle baseline** — there is no prior successful native-Paddle OCR run on this machine to diff against (it never completed), so a same-image accuracy comparison couldn't be done here. Worth spot-checking ONNX output against a known-good native-Paddle run on a machine where that path already works (e.g. Windows), since ONNX conversion can introduce small numeric differences in confidence scores.
- **Full end-to-end pipeline test** (browser "Run extraction" click, both OpenAI and NVIDIA providers) — in progress as of this entry.

---

## 2026-07-09 — Root-caused the PaddleOCR slowness via py-spy profiling

**No files changed for this entry — diagnostic finding for a known issue.**

Installed `py-spy` (a Python sampling profiler) into `.venv-ocr` and attached it (via `sudo`, run by the user interactively — `py-spy` requires root on macOS) to a live, hung `paddle_ocr.py` process while it processed the same tiny 1150×440px test tile.

**Result:** Two stack dumps taken ~30+ seconds apart both showed the exact same single frame:
```
__call__ (predict_det.py:245)
__call__ (predict_system.py:76)
ocr (paddleocr/paddleocr.py:668)
```
This is the text-**detection** model's native forward pass. A constant Python-level frame across dumps is expected here — Python can't see inside a single native/C++ inference call, so this does **not** indicate a Python-level infinite loop or a stuck/deadlocked process. CPU time climbed from 3:20 to 4:57 (Mach `ps` CPU-time column) across a 15-second wall-clock window — roughly 6-7 CPU-cores worth of concurrent work — confirming it's genuinely computing the whole time, just extremely slowly for the image size.

**Conclusion:** The standard `paddlepaddle` PyPI package (what PaddleOCR uses) ships CPU inference kernels that are primarily hand-optimized for x86 (via Intel MKL-DNN). Baidu's actual ARM/Apple-Silicon-optimized inference path is a *separate* package, **Paddle Lite** (`paddlelite`), which PaddleOCR does not use by default. This matches everything observed: the installed wheel is a genuine native arm64 build (ruling out emulation), MKL-DNN made no difference (it's an x86-only optimization anyway, so enabling it on ARM was a no-op at best), and a trivially small image still takes many CPU-minutes — consistent with unoptimized/reference-quality compute kernels rather than a bug or hang.

**Recommendation:** Given this is a fundamental limitation of the `paddlepaddle` package on this platform (not a config issue we can tune away), the most promising paths forward are, in order: (1) swap the OCR engine entirely for something with real Apple Silicon support — Apple's built-in Vision framework (`VNRecognizeTextRequest`, free, no install, hardware-accelerated) is the strongest candidate since it would need only a small Python/Swift bridge script in place of `paddle_ocr.py`; (2) try `paddlelite` directly instead of full `paddlepaddle` + `paddleocr` (more integration work, less proven for this exact PP-OCR model pipeline); (3) accept the current 10-minute timeout as a very slow but technically-working stopgap, understanding a full multi-tile page could take an hour or more.

---

## 2026-07-09 — Raised the OCR subprocess timeout as a stopgap (not a real fix)

### Changed
- **`server/lib/ocr.js`** — `runOCR`'s call to `runJsonPython` now passes `timeoutMs: 600000` (10 minutes) instead of `180000` (3 minutes). This buys more headroom per tile so an extraction attempt doesn't hard-fail at 3 minutes, but see the next entry — this alone does **not** fix the underlying problem, because a 1150×440px test tile still hadn't produced output after 5+ CPU-minutes, which is not normal "slow but working" behavior.

### Investigated (finding, no code change)
- Checked whether the installed `paddlepaddle` wheel lacked native Apple Silicon acceleration (the suspected "next cheapest fix"). It does not — confirmed the installed wheel tag is `cp312-cp312-macosx_11_0_universal2` and `libpaddle.so` is a genuine Mach-O arm64 binary (`file` command), not an x86/Rosetta-emulated one. So "install a properly accelerated build" is not applicable; the native build is already what's installed. The slowness is something else — likely a genuine bug/pathological code path, not merely unaccelerated-but-working inference, given a small test image took 5-7 CPU-minutes with no output. Next step: profile the hung process with `py-spy` to see what it's actually doing.

---

## 2026-07-09 — Tried and reverted: re-enabling MKL-DNN did not fix PaddleOCR slowness

**Context:** Following up on the known-issue entry below (PaddleOCR taking 7+ minutes per tile), tested whether the deliberate `FLAGS_use_mkldnn=0` in `server/scripts/paddle_ocr.py` was the cause.

### Changed then reverted
- `server/scripts/paddle_ocr.py` line 8: temporarily flipped `FLAGS_use_mkldnn` from `"0"` to `"1"`, ran a direct timed test against the same sample tile (`tmp_verify_01062/audit_tiles/01_top_title_wellhead.png`). After **5+ minutes (319s) of CPU time with still no output**, killed it — no improvement over the MKL-DNN-disabled baseline (which was killed after 430s, also with no output). Reverted the flag back to `"0"`, its original value, since the experiment showed no benefit.

**Conclusion:** MKL-DNN was not the bottleneck. The slowness is more fundamentally about PaddlePaddle's macOS/arm64 CPU inference path lacking real acceleration. Next things worth trying (not yet attempted): (a) raise `pythonRunner.js`'s 180s timeout substantially as a stopgap so extraction can at least complete, just slowly; (b) check whether a PaddlePaddle build with native Apple Silicon support exists (the current `paddlepaddle==2.6.2` wheel may simply be the generic x86-emulation-compatible one); (c) evaluate swapping PaddleOCR for a different OCR engine with better arm64 support (e.g. Apple's Vision framework via a small native bridge, or Tesseract).

---

## 2026-07-09 — Added unit test coverage for previously-untested modules

**Context:** `server/lib/pipeline.js` and `server/lib/storage.js` had zero test coverage despite being core, load-bearing modules (pipeline builds the legacy CSV/XLSX export rows; storage is the single persistence layer every other module reads/writes through). Added coverage for their pure/testable surfaces, following the existing `node:test` + `assert/strict` conventions in `tests/*.test.js`.

### Added
- **`tests/pipeline.test.js`** (10 tests) — covers `mapReviewItemToLegacyRow` (category→label mapping, confidence banding into High/Medium/Low, pixel→percent bounding-box conversion, null-page handling, rejected-reason vs needs-attention uncertainty messaging, default validation status) and `resolveDocumentFullPath` (path resolution with and without an explicit `document.path`).
- **`tests/storage.test.js`** (13 tests) — covers `migrate` (creates all 9 tables, idempotent), `upsertDocument` (insert + update-on-conflict-by-path, no duplicate rows), `getDocument`/`getDocumentByPath`, `insertPage`/`getPage`/`getPages`, `insertOcrResult` + `getOverlays` bbox JSON round-trip, `insertValidatedExtraction` + `getOverlays` sourceTileIds JSON round-trip, `updateReviewStatus` (updates row + records a `review_actions` entry, returns `null` for unknown IDs), `replaceDocumentProcessingData` (clears derived rows, keeps the document), and `makeId` (uniqueness/format). Each test uses its own isolated in-memory (`:memory:`) `better-sqlite3` database via `migrate(db)` — no shared state between tests, no real file written to disk.

**Verified:** `node --test tests/*.test.js` → all 43 tests pass (20 pre-existing + 23 new), 0 failures.

**Not covered (deliberately, out of scope for this pass):** `ocr.js`, `symbolDetection.js`, `preprocess.js`, `pythonRunner.js` (all thin wrappers whose only logic is spawning a Python subprocess — would need process mocking to test meaningfully) and `openaiValidation.js` (makes real HTTP calls — would need a fetch mock/stub, not present in this codebase's existing test conventions).

---

## 2026-07-09 — Known issue found (not fixed): PaddleOCR is too slow on this machine

**No files changed for this entry — recorded for visibility.**

After the venv fix above, a live extraction on `document-library/P&ID Files/DOC-G60 - EFFLUENT HOLDING TANKS P& I.D_.pdf` reached the OCR stage and failed with:

```
Python script timed out after 180000ms: server/scripts/paddle_ocr.py
```

Investigated directly: ran `paddle_ocr.py` by hand on a single cropped tile (`tmp_verify_01062/audit_tiles/01_top_title_wellhead.png`). It was still running after **7+ minutes at 98% CPU** with no result, so it was killed. PaddleOCR's models were already downloaded/cached (`~/.paddleocr/whl`, 16M — confirmed present), so this is not a one-time download cost; it is genuinely-slow CPU inference on every call.

**Likely cause:** `server/scripts/paddle_ocr.py` sets `FLAGS_use_mkldnn=0` (line 8), disabling Intel MKL-DNN acceleration, and the `paddlepaddle` PyPI wheel for macOS has no native Apple Silicon (Neon/Accelerate) acceleration path — so inference falls back to an unoptimized generic CPU path. On this arm64 Mac, that appears to make even a single small tile take minutes instead of seconds.

**Impact:** The 180-second timeout in `server/lib/pythonRunner.js` will trip on essentially every real extraction on this machine, since a full page is split into ~10 tiles and OCR runs per tile. The local OCR/preprocessing pipeline is effectively non-functional in practice here, even though the environment is now correctly installed and importable.

**Not fixed, because:** proper fixes need a decision from the user — e.g. (a) try enabling `FLAGS_use_mkldnn=1` to see if it's actually faster despite the deliberate disable, (b) investigate whether a different PaddleOCR/PaddlePaddle build with Apple Silicon support exists, (c) raise the timeout substantially as a stopgap (masks the problem, doesn't fix it), or (d) swap the OCR engine. Left for a follow-up decision rather than guessing.

---

## 2026-07-09 — Fix broken local Python OCR environment

**Context:** While testing the app end-to-end (running a live extraction on a real P&ID drawing), extraction failed immediately with `spawn ENOEXEC`. Root cause investigation traced it to the local Python environment used for OCR/rendering/symbol-detection, which turned out to be entirely non-functional on this machine.

### Removed
- **`.venv-ocr/`** (entire directory, 1.2G) — This was a Python virtualenv built on **Windows** (it only contained `Scripts/python.exe`, a Windows PE binary; no `bin/` directory existed at all, so nothing in it could execute on macOS). Confirmed gitignored (`.gitignore:2`) and untracked before deleting — no source or user data was in it.

### Added
- **`.venv-ocr/`** (recreated) — A fresh, native macOS virtualenv built with `/opt/homebrew/bin/python3.12 -m venv .venv-ocr`. Python 3.12 was chosen deliberately: the pinned `paddlepaddle==2.6.2` (see `server/scripts/ocr-requirements.txt`) is not published for Python 3.13 on PyPI for this platform, only 3.0.0+ is — so 3.13 (the system default) would not work.
- Installed all packages from `server/scripts/ocr-requirements.txt` into the new venv: `paddlepaddle==2.6.2`, `paddleocr==2.7.3`, `numpy==1.26.4`, `opencv-contrib-python==4.6.0.66`, `pymupdf==1.27.2.3`, `pillow==12.2.0`, plus their transitive dependencies (opencv, scikit-image, shapely, lmdb, pyclipper, etc.).
- Installed `setuptools` explicitly into `.venv-ocr` — not bundled by default in a fresh Python 3.12 venv with modern `pip`/`ensurepip`, but PaddleOCR imports it at runtime (`pkg_resources`). Without it, extraction failed a second time with `PaddleOCR is not installed ... No module named 'setuptools'`.

### Changed
- **`.env`** — `PYTHON=.venv-ocr/Scripts/python.exe` → `PYTHON=.venv-ocr/bin/python3`. The old value was a Windows-style path (`Scripts/python.exe`); macOS/Linux venvs use `bin/python3`. This is the env var `server/lib/pythonRunner.js` reads to `spawn()` every Python subprocess call (OCR, page rendering, symbol detection). No other lines in `.env` were touched (API keys, model names, port, document library dir all left as-is).

**Net effect:** Extraction on a real drawing now runs through the full pipeline (preprocess → OCR → symbol detection → candidates → OpenAI validation/audit → dedup → register) instead of crashing immediately. Verified via a live extraction run in the browser.

---

## 2026-07-09 — Repair corrupted npm native dependencies

**Context:** The dev servers (`npm run dev`, i.e. Vite + Express) both crashed on startup after a disk-full incident occurred earlier in the same session (disk hit 0 bytes free during an unrelated `/understand` codebase-analysis run, most likely interrupting an in-progress native module build).

### Changed
- Ran `npm rebuild` in the project root — recompiled native addons already present in `node_modules`. Fixed `better-sqlite3`'s compiled binary, which was failing with `dlopen ... slice is not valid mach-o file` (a corrupted/incomplete build artifact).

### Added
- Ran `npm install @rollup/rollup-darwin-arm64 --no-save` — installed a missing platform-specific optional dependency of Vite/Rollup (`Cannot find module @rollup/rollup-darwin-arm64`, a known npm optional-dependencies bug: https://github.com/npm/cli/issues/4828). `--no-save` was used deliberately so `package.json`/`package-lock.json` are untouched — this is a local environment repair, not a dependency change.

**Net effect:** `node ./node_modules/vite/bin/vite.js` and `node server/index.js` both start cleanly now.

---

## 2026-07-09 — Machine-level disk space cleanup (not project files)

**Context:** The disk (`/`, 228Gi) hit **0 bytes free** mid-session, blocking all further tool calls. This is outside the `extractiq` project itself but is recorded here since it was a precondition for the venv rebuild above, and future agents/readers should know the machine was this close to full.

### Removed (system-wide, outside this repo)
- `~/.npm` cache — **4.8G**, npm's package cache. Safe/reconstructible; npm re-downloads as needed.
- User confirmed clearing this before further action; additional cache-clearing (pnpm, node-gyp, Homebrew) was attempted but denied by the permission system as out-of-scope and was **not** performed.

No files inside the `extractiq` repository were affected by this step.

---

## Not yet done / explicitly out of scope so far

- No application source code (`src/`, `server/lib/`, `server/scripts/*.py`) has been modified.
- No new automated tests have been added yet (in progress as of this writing — see task tracker).
- `package.json` / `package-lock.json` were **not** modified (the rollup fix used `--no-save`).
