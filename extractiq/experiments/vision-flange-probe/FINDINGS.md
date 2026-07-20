# Vision-flange-probe — standalone experiment findings

**Date:** 2026-07-16 · **Document:** DOC-EXAMPLE (`doc-1784027324373-w7og0evs`, System 360 Seal Gas
Superheaters) · **Status:** experiment only, NOT integrated. No DB / pipeline / candidate code touched.

## Question
Can a targeted vision pass recover the 34% untagged-register gap (35/103 rows unreachable by text)?

## Ground truth (from the manager register `Example P&ID output - Sent for AI 2.xlsx`, 103 rows)
The 35 unrecoverable rows are **entirely flange-family**:
- 16 rows with `Tag = N/A` = **13 Flange + 3 double-block-&-bleed monoflange** (verified in the XLSX).
- 19 rows carry a flange serial (`360.1.209 … .227`) that exists in the register but is **not printed on
  the drawing** (0 occurrences in 804 OCR boxes).
- `Reference equipment = "Seal Gas Super Heaters"` on all 16 — i.e. no spatial locator in the register.

## What was tested
`probe.py` auto-derives candidate regions from the OCR output (step 1 of the spec): every printed `FL`
(flange) marker and DN-transition label (`50x25`, `100x50`, `20x15`, …), deduped within 70 px. The flange
serials are not printed and `detect_symbols.py` (circles + valve polygons) cannot find flanges, so these
printed anchors are the only automatic way to flag the tagless-symbol locations. Each region → crop
(±190 px) → OpenAI `gpt-5.4-mini` vision → `{symbol_type, visible_text, confidence}`. Raw output in
`results.json`; crops in `crops/`.

**Authoritative run: 25 regions** = 23 flange/reducer candidates (6 flange, 17 reducer after dedup) +
2 negative controls. (An earlier 11-region hand-picked sample gave the same qualitative picture.)

## Results (full auto-sweep, `results.json`)
- **Flange type accuracy: 3/6 (50%)** — identical-looking `25 FL` clusters get "flange" in some crops and
  "valve" in others; the model is inconsistent on these dense small symbols.
- **Reducer regions: 0/17 typed "reducer"** — called valve / valve-safety / valve-instrument instead.
  Partly a labeling nuance (these DN points also host valves/PSVs), but it shows the type output is noisy.
- **Text read:** essentially every crop read whatever text was printed (`25 FL`, `20x15`, `360 PSV 051`,
  `360.1 TIT 042`, `NC`, …) — but that is just OCR, which we already run.
- **Serial recovery: 0/25.** No crop produced a flange serial (`360.1.2xx`), because none is printed. The
  `360.1.*` strings it did read are valve/instrument tags that ARE printed, not the flange serials.
- **False positives:** the instrument-balloon control was missed (→ "pipe-only"); the blank-pipe control
  was correctly "pipe-only" (no false positive there). Reducers routinely mis-typed as valves.

**Mapping to the 35 GT rows (honest):** only ~8 of the 35 are *locatable* at all (the `FL` text markers);
27 have no printed anchor and no distinctive glyph, so they cannot even be cropped without solving
detection first. Of the locatable flanges, ~50% get the right type and 0% get a tag. Effective recovery
of the 35-row gap ≈ **4/35 correct component type, 0/35 tag.**

## Cost / latency (real)
- Per call: **332 input / ~25 output tokens**, ≈ **$0.00013**, **1.2–1.7 s** (gpt-5.4-mini, ~380×380
  crop = 1 vision tile). Pricing assumed $0.25/$2.00 per 1M in/out — token counts are measured, rescale
  cost linearly if pricing differs.
- **Whole document, this targeted pass: 25 calls, $0.0033, ~30 s** sequential (seconds parallelised).
- Production scale (e.g. 10k docs): ~**$33 total**. Cost is **not** the barrier.
- Full-page vision pass (untargeted): higher token count but still ~$0.01–0.05/doc.

## Conclusions
1. **Cost is not the objection** — a targeted flange pass is ~half a cent per document.
2. **Vision cannot close the real gap.** The flange *serials* are not on the drawing, so the best any
   pass (vision or CV) can produce is "flange here, DN X, Tag = N/A." That correctly matches the 16 N/A
   rows, but can never recover the 19 serial-flanges — those numbers are assigned in the engineer's
   register, not drawn.
3. **The flange has no distinctive geometric glyph.** It is an `FL` text label + a pipe node at a DN
   transition, visually entangled with reducer bowties and valve circles. A cheap "line-pair across a
   pipe" CV heuristic would be unreliable here and would fire on reducers instead. The most reliable cheap
   signal is the OCR `FL` token — but only 8 such tokens exist for ~32 flanges.
4. **Localization, not classification, is the blocker.** You cannot run a targeted pass without first
   locating the untagged flanges; 27 of ~35 have no printed anchor and no distinctive shape.

## Recommendation
Do **not** build a vision-LLM flange pass as the way to close this gap. It adds cost and ~30–40% error
without recovering the serials that make the rows useful. If flange *existence* recovery is wanted, the
cheapest honest path is OCR-anchor logic on the `FL`/DN tokens already extracted (free, but partial
coverage). Treat the 19 serial-flanges as structurally unrecoverable from the drawing and surface them as
`Tag = N/A` rather than pretending any model can read a number that was never printed.
