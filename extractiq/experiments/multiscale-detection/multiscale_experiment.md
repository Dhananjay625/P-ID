# Multi-scale symbol detection — recall test against a tuned Hough baseline

**Date:** 2026-07-17 · **Document:** DOC-EXAMPLE (`doc-1784027324373-w7og0evs`, System 360 Seal Gas
Superheaters), page 1, 3969×2806 px · **Status:** experiment only, NOT integrated. No pipeline, DB,
LLM, association or candidate code touched. The only production edit is Step A's tune to
`server/scripts/detect_symbols.py` (the circle detector); the multi-scale detector is a standalone
`server/scripts/detect_symbols_multiscale.py` that nothing imports.

Adapts the insight of Shteriyanov (TU/e MSc 2023, *Application of P&ID symbol detection and
classification for generation of material take-off documents*) — "detect at multiple scales, merge
with NMS" — to our **classical** detector, since we have no trained model or labels. One variable per
step: Step A is a baseline precision fix; Step B is the multi-scale recall test on top of it.

## Verdict up front

**Multi-scale detection is a LOSS on this page. Do not proceed.** It recovers nothing that survives a
box-tightness check, and it adds cost.

- **Balloons: no gain possible — the tuned baseline already gets 8/8, tightly (IoU ≥ 0.3).** There was
  nothing to recover.
- **Valves: the apparent "+4" is an artefact of the generous localization metric, not a real
  recovery.** Under any box-tightness test (IoU ≥ 0.2) the baseline localizes **0/16** valves and
  multi-scale also localizes **0/16**. The "+4" comes from oversized down-scale boxes (94–166 px wide)
  whose *centres* happen to fall on ~30–40 px valves — the circle detector still never boxes a valve.
- **Cost is real:** raw detections **69 → 92** (+23, all circles), of which **18 are wider than the
  largest real balloon**; **+1 new false positive on the approval/revision stamp**; **3 truth symbols
  double-counted** because NMS fails to merge a native box with its larger down-scale twin.

The recall gain the hypothesis predicted (symbols missed because they render small) **did not appear**:
on this page down-scaling makes the detector fire on *larger* features, not smaller ones, so it cannot
address the stated failure mode here at all.

---

## STEP A — the tuned Hough baseline

### What the CHANGELOG diagnosed, and what "the fix" actually is

`CHANGELOG.md` (2026-07-16 entry, lines 204–210) names the honest precision lever as: *tighten the
circle detector — raise `param2` off the over-firing `18`, add a circularity / fill-ratio test so text
loops stop registering.* It deliberately gives **no numbers** and says why (lines 207–210): the values
"require tuning and verification against the actual drawing ... attempting it blind would reintroduce
the same unverifiable-guess failure mode." So Step A is a measured sweep, not a blind edit.

The prior line-topology experiment already flagged this exact fix as untried and as "the single biggest
caveat in this report" (`symbol_localization_experiment.md` §7, §8.1).

### The sweep (`tune_hough.py` → `tune_sweep.json`)

param2 ∈ {18…42} × circularity ∈ {0.0…0.8}, measured against the hand annotation (8 balloons, 16
valves across two regions), uncapped so the true firing rate is visible. Clean `circularity = 0`
(param2-only) rows:

| param2 | raw circles | circle FP-zone dets | balloons | valves (centre-hit) |
|---|---|---|---|---|
| **18 (current)** | 279 | **36** (25 notes + 11 approval) | 8/8 | 11/16 |
| 22 | 91 | 7 | 8/8 | 4/16 |
| 26 | 53 | 0 | 8/8 | 1/16 |
| 30 | 35 | 0 | 7/8 | 0/16 |

### A bug in the circularity test, found and fixed before trusting any circularity number

An earlier revision of `tune_hough.py` computed the perimeter-support ("circularity") test on the
**working-scale** image. Measured 2026-07-17: a real balloon (`r1_PIT_062`) scores **0.944** perimeter
support at full-res but only **0.444** at scale 0.4535 — `INTER_AREA` averages the thin balloon outline
into grey above the ink threshold, so a working-scale test measures circularity against an image with
no circles in it and rejects every real balloon. That contaminated run is preserved as
`tune_sweep_workingscale_buggy.json` and its circularity>0 rows are discarded. `tune_hough.py` now
runs the test on the full-res mask (`detect_symbols.py` does the same in production).

Even done correctly, circularity ≥ 0.5 costs balloons (Hough's fitted circle is not perfectly
concentric with the ink outline), so it is not a free lunch. Gentle thresholds behave:

| config (both levers) | circle FP-zone dets | balloons | note |
|---|---|---|---|
| param2=22, circ 0.0 | 7 | 8/8 | param2 alone leaves 7 stamp circles |
| **param2=22, circ 0.2** | **0** | **8/8** | **chosen — both levers pull weight** |
| param2=22, circ 0.3 | 0 | 7/8 | circularity starts eating balloons |
| param2=26, circ 0.0 | 0 | 8/8 | single-lever equivalent |

### Chosen tune and applied fix

**`param2 = 22` + full-res perimeter-support gate `≥ 0.2`** — the literal two-part fix the CHANGELOG
diagnosed, with **both levers measurably contributing**: param2=22 alone still leaves 7 false circles
in the stamp zones; the circularity gate removes exactly those. Applied to
`detect_symbols.py:detect_instrument_circles` (param2 constant + new `perimeter_support` helper).
(param2=26 alone is a measured single-lever alternative; noted, not chosen, to stay faithful to the
diagnosed two-part fix.)

**Tuned baseline, run through the real production `detect_symbols.py`:** **69 detections total = 66
`instrument_circle` + 3 `valve_or_inline_symbol`** (`baseline_symbols.json`).

- The **circle** detector's notes/approval-stamp false positives go **36 → 0** (verified by eye on the
  overlay: no red box in the notes prose or the approval stamp).
- **66 circles is under the 80-cap**, so the per-page cap is **no longer binding** after tuning — the
  earlier "cap is hit" symptom (`CHANGELOG.md` 2026-07-16, 80/page) is a consequence of the untuned
  over-firing, not of real symbols being clipped.
- The **3 residual FP-zone detections are from the untouched VALVE/contour detector**, sitting in
  *border* reference letters/numerals — not the notes or stamp. The valve detector's separate known bug
  (`RETR_EXTERNAL` / area threshold) is **out of scope** and was not touched.

---

## STEP B — multi-scale, tested against the tuned baseline

### Method (`detect_symbols_multiscale.py`)

Run the **same tuned** `detect_symbols.py` detectors at page factors **1.0 / 0.75 / 0.5** (imported, so
Step A's tune is inherited — A/B stays honest), rescale every detection back to full-res, and merge
across scales with greedy IoU-NMS (threshold 0.45, per symbol type, reusing `detect_symbols.iou`). No
new dependency. 0.5 is the floor: at 0.5 the working image (1984 px) is already below the detector's
1800 px internal clamp, and below that thin outlines are destroyed.

### The A/B overlay

![baseline (red) vs multi-scale (blue) vs truth (green)](overlay_baseline_vs_multiscale.png)

Red = tuned baseline · Blue = multi-scale merged · Green = hand-annotated true symbols · Orange = the
two annotated truth regions · Magenta = known false-positive zones. Zoom crops: `zoom_region1.png`,
`zoom_region2.png`, `zoom_notes_block.png`, `zoom_approval_revision.png`.

### Numbers, read off `metrics.json` — not estimated

**Raw detection count:** baseline **69** → multi-scale **92** (+23; all circles, 66 → 89). Pooled across
scales = 157 before NMS; NMS keeps 69 from scale 1.0, 11 from 0.75, 12 from 0.5.

**True positives found by multi-scale that the baseline missed — the critical check:**

| localization test | balloons base→multi | valves base→multi |
|---|---|---|
| generous (centre-in-either, prior experiment's metric) | 8/8 → 8/8 | 1/16 → **5/16** |
| any overlap (IoU ≥ 0.001) | 8/8 → 8/8 | 2/16 → 8/16 |
| **tight (IoU ≥ 0.2)** | **8/8 → 8/8** | **0/16 → 0/16** |
| tight (IoU ≥ 0.3) | 8/8 → 8/8 | 0/16 → 0/16 |

The "+4 valves" exists **only** under the generous centre-hit metric. The four symbols it credits are
hit by grossly oversized boxes:

| valve (truth width) | multi-scale box(es) that "hit" it |
|---|---|
| `r1_reducer_50x25_left` (29 px) | 164 px @ scale 0.5 |
| `r1_globe_valve_50` (36 px) | 94 px @ 0.75 **and** 166 px @ 0.5 |
| `r1_globe_valve_20_left` (40 px) | 164 px @ 0.5 |
| `r1_globe_valve_20_right` (40 px) | 94 px @ 0.75 |

A 164 px box "finding" a 29 px reducer is the generous metric accepting a blob whose centre lands
nearby — not a localization. Under IoU it is correctly 0/16, same as baseline. **The circle detector
cannot box a valve tightly at any scale; multi-scale just multiplies the loose overlaps.**

**New false positives introduced by multi-scale (vs the known FP zones):**
- **+1 in the approval/revision stamp zone** — a scale-0.5 circle on the "Approved – Final / Accepted as
  Noted…" checkbox column (verified by eye, `zoom_approval_revision.png`). This is the text-loop FP the
  brief warned multi-scale could reintroduce: the tuned baseline killed it at native scale; the 0.5
  down-scale brings it back.
- **notes_block stays 0** (both baseline and multi-scale) — that half of the tune holds.
- Border valve FPs unchanged at 3 (untouched detector).

**Double-counting (the specific failure mode the brief asked to check — confirmed present):** 3 truth
symbols carry 2 merged boxes each — `r1_PV_062`, `r2_PDIC_064` (balloons) and `r1_globe_valve_50`
(valve). NMS fails to merge them because a native ~64 px box and its ~130 px down-scale twin overlap at
IoU < 0.45. So part of the raw "+23" is the same symbol counted twice, not new coverage.

**Box-size profile (why precision suffers):** 18 of the 23 added circles are **wider than the largest
baseline circle (81 px)**; scale-0.5 additions have median width 132 px, max 166 px — roughly 2–2.5× a
real balloon (~64 px). Down-scaling shifts the detectable radius band toward *larger* full-res features,
so it brackets clusters and labels rather than finding small-rendered symbols.

---

## Why the hypothesis did not hold here

The hypothesis was: real symbols are missed because they render *smaller* than the native Hough radius
band. But the detector down-scales the whole page before Hough, and its radius window is
`9..42 × internal_scale`. Feeding a *smaller* page maps a fixed working-radius band onto *larger*
full-res radii — so the extra scales probe **bigger** features, not smaller ones. On this drawing the
symbols that are actually missed (valves) are missed because they are **not circular**, which no amount
of re-scaling a circle detector fixes. Multi-scale is aimed at a failure mode this page does not have.

## Honest limits of this test

- **One page, two hand-annotated regions, 24 symbols (8 balloons + 16 valves).** Region 1 (the prior
  experiment's 10 symbols) is reused verbatim; Region 2 is new hand annotation and is unverified by a
  second party. Every rate is a sample rate.
- **Balloons page-wide are un-annotated.** The page carries dozens of instrument balloons outside the
  two regions; most extra blue boxes on the overlay land on real balloons, so the +23 raw is **not**
  all false — but it is not scorable without more annotation, and the part that *is* scorable (tight
  localization) shows no gain.
- **Marked-up, redacted sheet** (green/yellow highlighter, blue handwriting, black redaction) — same
  caveat as the prior experiment; redaction blocks were inert for both detectors.
- **Generous vs tight metric:** the prior experiment used the generous centre-hit test for *localization
  quality*; here it actively misleads, which is itself the finding. Both are reported.

## Recommendation

**Do not integrate multi-scale detection.** It delivers no tight-localization recall on either symbol
class on this page, and it costs raw count, oversized boxes, a reintroduced stamp FP, and cross-scale
double-counts. Rounding the generous "+4 valves" into a recall win would be exactly the
clean-looking-but-wrong move this log exists to catch.

If valve recall is the goal, the evidence (here and in `symbol_localization_experiment.md` §8) points
elsewhere: valves are **not circles**, so the lever is a **non-circular inline-symbol detector**
(line-topology scoped to reducers/bowties/spectacle-blinds, or template/relational matching), not
re-scaling the circle detector. **Step A's tune is worth keeping on its own merits** — it eliminates the
36 stamp/notes circle FPs with zero balloon loss and unbinds the 80-cap — but that is a precision fix,
decided separately from this negative multi-scale result.

## Artifacts

All under `experiments/multiscale-detection/`, plus the two production files (`detect_symbols.py` Step-A
diff; new `detect_symbols_multiscale.py`).

| file | what |
|---|---|
| `overlay_baseline_vs_multiscale.png` | **the A/B overlay** — red baseline, blue multi-scale, green truth, magenta FP zones |
| `zoom_region1/2.png`, `zoom_notes_block.png`, `zoom_approval_revision.png` | eyeball-verification crops |
| `baseline_symbols.json`, `multiscale_symbols.json` | raw detector output (69 and 92) |
| `metrics.json` | every number above: generous + IoU-tight recall, double-counts, new-box breakdown, recovered-valve box widths |
| `tune_hough.py`, `tune_sweep.json` | Step-A sweep (full-res circularity) |
| `tune_sweep_workingscale_buggy.json` | preserved buggy run (working-scale circularity — evidence, discarded) |
| `truth_data.py` | hand annotation (Region 1 verbatim from the prior experiment; Region 2 new) |
| `analyze_and_overlay.py` | Step-B scoring + overlay harness |

Reproduce:

```
.venv-ocr/bin/python experiments/multiscale-detection/tune_hough.py
.venv-ocr/bin/python server/scripts/detect_symbols.py --image-path data/renders/doc-1784027324373-w7og0evs/pages/page-1.png --document-id doc-1784027324373-w7og0evs --page-number 1 > experiments/multiscale-detection/baseline_symbols.json
.venv-ocr/bin/python server/scripts/detect_symbols_multiscale.py --image-path data/renders/doc-1784027324373-w7og0evs/pages/page-1.png --document-id doc-1784027324373-w7og0evs --page-number 1 > experiments/multiscale-detection/multiscale_symbols.json
.venv-ocr/bin/python experiments/multiscale-detection/analyze_and_overlay.py
```
