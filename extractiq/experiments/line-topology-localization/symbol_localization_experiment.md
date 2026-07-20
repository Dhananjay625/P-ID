# Line-topology symbol localization — Phase 1 falsification test

**Date:** 2026-07-17 · **Document:** DOC-EXAMPLE (`doc-1784027324373-w7og0evs`, System 360 Seal Gas
Superheaters), page 1, 3969×2806 px · **Status:** experiment only, NOT integrated. No pipeline, DB,
LLM, association or candidate code touched. `detect_symbols.py` and `symbolDetection.js` are
unmodified.

## Question

Does localizing by pipe-network topology (OSSR-PID: Paliwal, Sharma, Vig, IJCNN 2021,
arXiv:2109.03849 — contour trace → slope-continuity line detection → gap = candidate region) beat
shape-based localization (HoughCircles) on our actual page, for candidate-region quality?

Single variable: **localization only**. No classifier, no DGCNN/ResNet/ArcFace, no integration.

## Verdict up front

**Split, and the split is exactly along the line the brief predicted.**

- **The known false-positive sources are eliminated: 38 → 0.** Not reduced — zero. Confirmed by eye
  on the overlay, not inferred.
- **Valves: a wash on hit-rate (5/7 both), a real win on precision** (12 boxes vs 21 in the truth
  region; 0 vs 3 false hits on line labels).
- **Balloons: it fails. 0/3 by the intended mechanism.** The single apparent hit is an artefact
  (see below) and should not be counted.
- **The mechanism that fires is not the mechanism the paper describes** — see "The uncomfortable
  finding".

**Recommendation: do not proceed to Phase 2 on this evidence.** Not because the idea is worthless —
the FP elimination is real and large — but because what it buys (precision on inline symbols) is
reachable more cheaply, and what we most need (balloons) is exactly what it cannot do. Detail in
"Recommendation".

---

## 1. What is actually in the existing code

Read in full before any change. Claims are `file:line`.

### `server/scripts/detect_symbols.py` (147 lines, two independent detectors)

- **`detect_instrument_circles`** (`:25-58`) — downscale to max 1800 px (`:132`), `medianBlur`,
  `cv2.HoughCircles` `dp=1.2, param1=80, param2=18` (`:30-39`), radius 9–42 at scale, then radius
  8–55 (`:48`) and ≥12 px box (`:51`) filters. **`param2=18` is a low accumulator threshold — this
  is the over-firing knob**, as `CHANGELOG.md:188` already concluded.
- **`detect_valve_like_symbols`** (`:61-90`) — **not polygon template matching.** It is
  `threshold(resized, 235, 255, THRESH_BINARY_INV)` (`:63`), `findContours` with `RETR_EXTERNAL`
  (`:64`), `approxPolyDP` at 5% perimeter keeping **3–6 vertices** (`:73-75`), area 20–2200 (`:68`),
  size 12–95 px (`:79`), aspect 0.35–3.2 (`:82`). A vertex-count bucket.

### `server/lib/symbolDetection.js` (13 lines)

A shell. Resolves the script path and shells out via `runJsonPython` with a 90 s timeout
(`:6-11`); returns `payload.symbols` or `[]` (`:12`). No filtering, no logic. Nothing to A/B.

### Three corrections to the brief's framing

**(a) The script cannot emit 552–1050 symbols.** Both detectors are hard-capped: `circles[0][:120]`
(`:43`), then `dedupe_symbols(...)[:80]` on each (`:58`, `:90`). Ceiling 160. The 552–1050 figures
in `CHANGELOG.md:187` are **uncapped instrumentation**, measured separately. Comparing a new
uncapped detector against the old detector's *truncated* output would flatter the new one by
construction, so **both are reported below** (`sweep.py:29-95` removes only the caps, changing
nothing else).

**(b) This page fires 279 raw circles, not 552–1050.** DOC-EXAMPLE page 1 does not appear to be
among the 6 pages measured for `CHANGELOG.md:187`. The 5–13× over-firing range is **not quoted for
this page**; 279 is what was measured here.

**(c) `RETR_EXTERNAL` (`:64`) means the valve path structurally cannot see letter counters.** The
holes in "P" and "0" are *internal* contours; `RETR_EXTERNAL` discards them by construction. So the
letter-counter false positives can only come from `HoughCircles`. Confirmed by measurement: the
valve path emits **2 detections on the entire page, even uncapped** — only 40 external contours
exist, because at threshold 235 the drawing's linework merges into a few huge contours that the
`area > 2200` filter (`:68`) then discards. **The valve detector is not over-firing; it is
inert.** Today's valve-ish hits come from the *circle* detector, because `⊗` globe valves are round.

---

## 2. Method, and one substitution

Implemented in `server/scripts/detect_symbols_linetrace.py` (standalone; nothing imports it).
Binarize at 128 → `findContours(RETR_LIST, CHAIN_APPROX_NONE)` → sample every 3rd point → grow
maximal runs that stay slope-continuous **and** straight (max perpendicular deviation from the
chord) → non-line stretches flanked by qualifying runs become candidates.

**The load-bearing design decision.** A letter has curvature everywhere, so a naive
"not-a-line ⇒ candidate" rule fires on *every letter in the notes block* — reproducing the exact
false positives the method is meant to reject. The paper's claim is narrower: a candidate is a
discontinuity that **interrupts a line**. So a region becomes a candidate **only if anchored to a
qualifying straight run**. That anchoring rule *is* the mechanism under test. Anchor count is
recorded per candidate, never assumed:

- `anchors == 2` → spliced inline into a pipe (**valve case**)
- `anchors == 1` → a line terminates here (**balloon-leader case**)

Tallied separately, per the brief — never averaged.

**Straightness is checked against the chord, not step-to-step** (`detect_symbols_linetrace.py:98`).
A traced circle's slope changes slowly, so a pure incremental-angle test absorbs an entire balloon
into one "line" run and the method silently detects nothing.

### potrace → OpenCV (substitution, with the tradeoff)

`pypotrace` is not installed and was not made to install. The venv's `pip` is broken — its shebang
points at `/Users/.../P&ID AI 2/extractiq/.venv-ocr/bin/python3.12`, a stale path from before the
directory was renamed to `PID_AI_2`. Getting potrace would mean repairing the venv, `brew install
libagg potrace`, then building pypotrace from source via Cython (effectively unmaintained; known to
fail on py3.12/arm64). **The venv was left alone** — out of this experiment's blast radius.

- **What we lose:** potrace's despeckling of raster noise.
- **What we don't lose:** the Bézier fit. The method needs *sampled points along a path*; potrace's
  curves would be resampled straight back into points. The fit buys nothing here.
- **Guard:** if the new detector had failed via noisy/fragmented contours, that would be a
  **confound of this substitution, not a failure of the method**. It did not fail that way — it
  failed on plain circles, which is a property of the method, not of the tracer.

### Two measured mistakes, corrected (not silently)

- **A 2×2 `MORPH_OPEN` — my potrace-despeckle substitute — collapses 2240 contours to 247.** It
  shatters thin pipe strokes. Default **off**; retained only as an opt-in `--denoise` flag.
- **The 1800 px downscale inherited from `detect_symbols.py:132` costs 7747 → 2240 contours**;
  sub-pixel-wide lines average into the background. For a method whose premise is line *continuity*
  this is destructive — quantified as variant **D** below rather than silently avoided.

---

## 3. Raw candidate counts — old vs new, this page

From `sweep.py` → `counts.json`.

| detector | total | breakdown |
|---|---|---|
| **OLD as-shipped** (what the pipeline sees) | **82** | 80 circles (cap hit) + 2 valves |
| **OLD uncapped** (comparable to new) | **281** | 279 circles + 2 valves; 279 raw Hough pre-filter |
| **NEW A** full-res, `angle_tol=18°`, `min_line_px=25` | **171** | 105 spliced + 66 termination |
| **NEW B** full-res, `angle_tol=10°`, `min_line_px=40` | **141** | 77 spliced + 64 termination |
| **NEW C** full-res, `angle_tol=28°`, `min_line_px=15` | **311** | 189 spliced + 122 termination |
| **NEW D** downscaled to 0.4535 (old detector's scale) | **16** | 4 spliced + 12 termination |

Variants shown rather than one picked silently, per the brief. **D confirms the downscale destroys
the method** (923 → 311 contours; 171 → 16 candidates). **C fires more than the old detector
uncapped** (311 > 281) — loosening to recover recall costs the entire precision advantage.

## 4. Candidates on known false-positive zones — page-wide

From `overlay.py` → `zone_tally.json`. Zone rectangles were **read off the render by eye** (see
`_page_overview.png`, `_zoom_*.png`) and re-checked against the drawn overlay; box→zone assignment
is then exact geometric containment. The rects are published in `zone_tally.json` for re-check.
Eyeballing 171 boxes by hand would have been less accurate, not more.

| zone | OLD uncapped | NEW A |
|---|---|---|
| notes_block (numbered prose) | **25** | **0** |
| approval_revision (stamp + revision table) | **11** | **0** |
| border_letters_left / right | 1 / 1 | 0 / 0 |
| border numerals top / bottom | 0 / 0 | 0 / 0 |
| title_block_right | 0 | 0 |
| **total** | **38** | **0** |

**Verified by eye, not just arithmetic** — `zone_notes_block.png` and `zone_approval_revision.png`
show red boxes littering the notes prose and the "Approved – Final / Revise & Re-submit" stamp, with
**no** new-detector box anywhere in either. The anchoring rule does what it was designed to do: text
carries no long straight runs, so no candidate is ever formed. **The brief's core hypothesis is
confirmed on this axis.**

Two honest asides:
- Hough fires on the **left** notes column but not the right — the right column uses a different,
  thinner font. The FP rate is font-dependent, so 38 is not a stable constant.
- **Neither detector fires on the black redaction blocks** (0/0, `zone_tally.json`), so redaction is
  not confounding this comparison.

### This page is a marked-up drawing, not a clean one

Worth recording: the render carries **green highlighter over the process lines, yellow highlighter
on balloons/labels, blue handwriting** ("#3 2021, 6820 ppm") **and black redaction blocks**. The
highlighter is translucent so linework survives binarization at 128, and the redaction blocks proved
inert for both detectors — but this is not a pristine sheet, and results on a clean drawing may
differ.

## 5. True valves vs true balloons — hand-annotated region

There is **no symbol-level ground truth in this repo**. The manager's register is a *tag* list with
no coordinates (`scripts/scoreGroundTruth.mjs:24-38`), and the answer-key boundary forbids the
pipeline reading it. So truth here = hand-annotation, read off the page at 2.2× with a coordinate
grid (`_truth_grid.png`), for **one dense region**: `x[3050,3650] y[480,900]`. Fully-visible symbols
only. **N = 10. This is a sample and is not extrapolated to the page.**

From `truth_check.py` → `truth_check.json`:

| detector | boxes in region | **valves** | **balloons** | line-label FPs |
|---|---|---|---|---|
| OLD uncapped | 21 | 5/7 | **3/3** | 3/4 |
| OLD as-shipped | 8 | 1/7 | 3/3 | 2/4 |
| **NEW A** (default) | **12** | **5/7** | **1/3 → really 0/3** | **0/4** |
| NEW B (strict) | 8 | 2/7 | 1/3 | 0/4 |
| NEW C (loose) | 26 | 5/7 | 3/3 | 0/4 |
| NEW D (downscaled) | 1 | 0/7 | 1/3 | 0/4 |

### Valves — parity on recall, genuine win on precision

**5/7 for both.** The new detector is not *better* at finding valves; it is **cleaner** — 12 boxes
vs 21 for the same 5 hits, and 0 vs 3 false hits on the `360.1.RB.xxx` line labels.

**The 2 misses are structural, and they matter more than the 5 hits.** Both `⊗` globe valves on
vertical branches are missed outright (verified by eye — `_verify_balloons.png`, no box at all).
Cause: the pipe stub above each `⊗` is ~20 px, below `min_line_px=25`, so it never qualifies as an
anchor. This is why variant **B** (`min_line_px=40`) collapses to 2/7.

> **The method needs long lines to anchor to. Dense P&IDs have short runs between tightly packed
> symbols.** That tension is intrinsic, not a tuning miss: raise the threshold and you lose densely
> packed symbols; lower it and short text strokes start qualifying as pipes, which is what variant C
> does when it fires 311 > 281.

### Balloons — the caveat is confirmed. It does not transfer.

**0/3 by the intended mechanism.** The `1/3` in the table is an **artefact and should not be
counted**: `PDIC_062` is a DCS/shared-display symbol — a circle drawn **inside a square** (ISA
convention). Verified by eye (`_verify_balloons.png`): the candidate boxes trace **the square's left
and bottom edges**. It was anchored by the square's straight edges, not by a pipe or leader. The
circle itself is never detected. `PIT_062` and `PV_062` — plain circles — produce nothing.

The old Hough detector gets **3/3**, because balloons *are* circles and that is precisely what Hough
is for.

Variant C recovers 3/3 balloons, but only by firing **311 page-wide vs the old detector's 281** —
i.e. balloons come back only once you loosen past the point where any precision advantage exists.
That is not a win; it is the tradeoff refusing to be dodged.

**Mechanistically this was predictable and is now measured:** a balloon on an offset leader is not a
gap in a pipe. The leader *terminates* at it (1-anchor at best), and the balloon's own contour is a
smooth closed curve with no straight run anywhere. The paper's method finds symbols that interrupt a
line; a balloon interrupts nothing.

## 6. The uncomfortable finding

**The mechanism doing the work is not the mechanism the paper describes.**

Of the 6 hits in the truth region, **exactly one** (`reducer_50x25_left`) was found via
`anchors == 2` — the spliced-into-a-pipe case the paper is built around. Every other hit is
`anchors == 1`, a line *termination*. Page-wide, variant A is 105 spliced / 66 termination, but in
the region where symbols were actually verified, the spliced path found one symbol.

So the headline "symbols are gaps in pipes" is **not** what is localizing our symbols. Terminations
are. And terminations are a much weaker signal — every line end, every leader, every dash in a
dashed line is a termination candidate. That is consistent with `globe_valve_50` collecting **4
separate boxes** for one valve: the method fragments a single symbol into several candidates rather
than bracketing it once.

This matters because it undermines the transfer argument. We would not be adopting OSSR-PID's
validated mechanism; we would be adopting a weaker cousin of it that happens to fire on our drawing,
whose behaviour on the paper's own benchmark is unknown.

## 7. Honest limits of this test

- **One page, one region, N = 10 symbols.** Nothing here supports a page-level or corpus-level
  claim. The 38 → 0 FP result is page-wide and solid; the 5/7 and 0/3 are a small sample.
- **The paper's 10482/10630 is on their synthetic Dataset-P&ID.** Not quoted, not assumed, not
  compared against. Per the brief.
- **Hand-annotation is mine, not the manager's.** The `⊗`/`▷◁`/balloon identifications are read off
  the drawing at 2.2× and are reviewable in `_truth_grid.png`; the rects are in `truth_check.py:26-49`.
- **potrace substituted** (§2). It did not cause the balloon failure — that is a property of the
  method — but it remains an unquantified difference from the paper.
- **A marked-up, redacted sheet** (§4), not a clean drawing.
- **No tuning budget was spent on the old detector.** The obvious precision fix for Hough —
  raise `param2` from 18, add a circularity/fill-ratio test — is exactly what `CHANGELOG.md:205-206`
  already identifies as the honest lever, and it was **not** tried here. So "new beats old on
  precision" compares against an *untuned* baseline. That is the single biggest caveat in this
  report.

## 8. Recommendation

**Do not proceed to Phase 2 (classifier, integration) on this evidence.** Rounding this into "the
FP elimination is dramatic, let's build it" would be the clean-looking-but-wrong move this log
exists to catch.

The reasoning:

1. **What it buys, we may be able to buy cheaper.** The entire measured advantage is precision on
   inline symbols. But the baseline it beats is untuned, and `CHANGELOG.md:205` already names the
   cheap fix (raise `param2`, add a circularity test). **That experiment costs an afternoon and has
   not been run.** It must be run *before* committing to a topology rewrite, or we will never know
   whether we rebuilt localization to fix a one-line threshold.
2. **What we most need, it cannot do.** Balloons are the tagged, register-bearing symbols — the
   things that become rows the scorer counts. Line-topology finds **0/3** of them by mechanism.
   Hough finds 3/3. Replacing Hough with this would *lose* balloon localization outright.
3. **The mechanism doesn't transfer as advertised** (§6). We would be adopting terminations, not
   gaps, with no benchmark behind them.
4. **The anchor-length tension is intrinsic** (§5), and our drawings are dense.

**If anything is taken forward, the honest framing is narrow:** line-topology is a plausible
*complement* for inline symbols that have no circular glyph — reducers, spectacle blinds, bowtie
valves — where the current valve path is **inert (2 detections page-wide)** and Hough cannot help
because those symbols are not round. That is a real, unfilled gap, and it is a much smaller claim
than "replace shape-based localization". It also directly addresses the prior probe's conclusion
that *"localization, not classification, is the blocker"*
(`experiments/vision-flange-probe/FINDINGS.md:62`) — but note the same probe found flanges have no
distinctive glyph and sit at DN transitions, which is exactly where reducers live, so overlap with
the flange problem needs checking before it is claimed as a win.

**Suggested order, cheapest first — a decision for you, not a next step I take:**

1. Tune the existing Hough (`param2`, circularity/fill-ratio) and re-measure the 38 FP zones. One
   afternoon. May close most of the gap with no new detector.
2. Only if (1) plateaus: consider line-topology **scoped to non-circular inline symbols**, where
   `detect_valve_like_symbols` is currently contributing nothing.
3. Do not consider it for balloons on this evidence.

---

## Artefacts

All under `experiments/line-topology-localization/`. Nothing outside it, plus the one new
standalone `server/scripts/detect_symbols_linetrace.py`, was touched.

| file | what |
|---|---|
| `overlay_side_by_side.png` | **the main visualization** — old (red) vs new (blue=spliced, amber=termination), FP zones in magenta |
| `overlay_combined.png` | both detectors on one full-res page |
| `zone_notes_block.png` | **25 red boxes on notes prose, 0 new** — the headline result, by eye |
| `zone_approval_revision.png` | **11 red on the approval stamp, 0 new** |
| `_verify_balloons.png` | **proof the PDIC hit is the square, and both `⊗` valves are missed** |
| `_truth_grid.png` | the hand-annotation source, 2.2× with coordinate grid |
| `_page_overview.png`, `_zoom_*.png` | zone identification |
| `counts.json`, `zone_tally.json`, `truth_check.json` | raw numbers behind every table above |
| `sweep.py`, `overlay.py`, `truth_check.py` | the harness; standalone, nothing imports them |

Reproduce:

```
.venv-ocr/bin/python experiments/line-topology-localization/sweep.py
.venv-ocr/bin/python experiments/line-topology-localization/overlay.py
.venv-ocr/bin/python experiments/line-topology-localization/truth_check.py
```
