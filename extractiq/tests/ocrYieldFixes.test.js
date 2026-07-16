// Phase 1.5 — OCR-yield defect 1 (repair ordering), confirmed against the ground-truth document
// before being fixed. Every fixture below is REAL data from that drawing, not invented.
//
// The OCR audit showed OCR is not the bottleneck: it reads 83.6% of the tags that are actually printed
// on the page. We then throw ~40% of that away. This file pins the repair-ordering half of that loss.
//
// DEFECT 2 (balloon reassembly, candidates.js) WAS REVERTED on 2026-07-15: paired with the repair
// ordering fix it made the end-to-end pipeline a net regression (recall 0.395 -> 0.249). Its tests were
// removed with the code. See CHANGELOG 2026-07-15 for the isolating re-verification.

import assert from "node:assert/strict";
import test from "node:test";
import { repairResult } from "../server/lib/tagRepair.js";
import { validateExtractionResult } from "../server/lib/validation.js";
import { repairValidateAssemble, isRegisterReviewItem } from "../server/lib/pipeline.js";

// ─────────────────────────────────────────────────────────────────────────────────────────────
// DEFECT 1 — REPAIR ORDERING.
//
// CONFIRMED: validateExtractionResult runs at pipeline.js:186 on the RAW model output; repairTag
// only runs later, inside assembleValidatedRow at pipeline.js:194. So the deterministic gate judges
// the uncorrected tag. Three real tags (360.1.RB.576, .453, .569) were found stored with the CORRECT
// repaired tag AND rejected_reason="invalid_tag_pattern" — repaired, then killed for a defect that no
// longer existed.
//
// OCR reads `RB` as `R8` (glyph confusion). Raw OCR boxes on this drawing: '360.1.R8.569',
// '360.1.R8.453', '230.1.R8.188'.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const page = { pageNumber: 1, imageWidth: 3969, imageHeight: 2806 };
const ocrCtx = { ocrResults: [], blankMetrics: null };

const result = (over = {}) => ({
  category: "valve",
  tag: "360.1.R8.569",
  description: "ball valve",
  evidenceText: "360.1.R8.569",
  confidence: 90,
  bbox: { x: 100, y: 100, width: 60, height: 20 },
  needsReview: false,
  rejectedReason: "",
  ...over
});

test("DEFECT 1 (the bug): the RAW glyph-corrupted tag is rejected by the gate", () => {
  const v = validateExtractionResult(result(), page, ocrCtx);
  assert.match(v.rejectedReason, /invalid_tag_pattern/, "this is what kills it today");
});

test("DEFECT 1 (the fix): repairing FIRST makes the same tag pass the gate", () => {
  const { result: repaired, repair } = repairResult(result());
  assert.equal(repair.repaired, true);
  assert.equal(repaired.tag, "360.1.RB.569", "R8 -> RB via grammar, not via any answer key");

  const v = validateExtractionResult(repaired, page, ocrCtx);
  assert.doesNotMatch(v.rejectedReason || "", /invalid_tag_pattern/, "repaired tag is a valid tag");
});

test("DEFECT 1: the other two real casualties recover too", () => {
  for (const [raw, fixed] of [["360.1.R8.453", "360.1.RB.453"], ["230.1.R8.188", "230.1.RB.188"]]) {
    const { result: rep } = repairResult(result({ tag: raw, evidenceText: raw }));
    assert.equal(rep.tag, fixed);
    const v = validateExtractionResult(rep, page, ocrCtx);
    assert.doesNotMatch(v.rejectedReason || "", /invalid_tag_pattern/, raw);
  }
});

test("DEFECT 1: repairing does NOT weaken the gate — genuine junk is still rejected", () => {
  // The ordering change must not become a backdoor for letting bad tags through.
  const { result: rep } = repairResult(result({ tag: "SCALE | REV.", evidenceText: "SCALE" }));
  const v = validateExtractionResult(rep, page, ocrCtx);
  assert.match(v.rejectedReason, /invalid_tag_pattern/, "unrepairable junk stays rejected");
});

test("DEFECT 1: repairResult leaves evidenceText untouched (OCR-evidence matching must still work)", () => {
  const { result: rep } = repairResult(result());
  assert.equal(rep.evidenceText, "360.1.R8.569", "evidence is what OCR SAW, not what we corrected it to");
});

// THE TEST THAT ACTUALLY PINS THE ORDERING.
//
// The tests above prove repair-then-validate WORKS, but they call repairResult themselves — so they
// pass even if the pipeline calls the gate first. A mutation run proved exactly that: reverting the
// pipeline's order did not fail a single test. This one drives the real pipeline code path
// (repairValidateAssemble), so reverting the order there fails HERE.
test("DEFECT 1 (ordering, real code path): a glyph-corrupted tag survives into the register", () => {
  const ocrBox = {
    id: "ocr-1", documentId: "doc-1", pageNumber: 1, sourceTileId: "t1",
    rawText: "360.1.R8.569", cleanedText: "360.1.R8.569",
    bbox: { x: 100, y: 100, width: 60, height: 20 }, confidence: 92
  };
  const { row, repair } = repairValidateAssemble({
    result: result(),                 // raw tag "360.1.R8.569", category "valve"
    page,
    ocrResults: [ocrBox],
    documentId: "doc-1",
    ids: {}
  });

  assert.equal(repair.repaired, true, "the pipeline must repair the tag");
  assert.equal(row.tag, "360.1.RB.569");
  assert.doesNotMatch(row.rejectedReason || "", /invalid_tag_pattern/,
    "the gate must have judged the REPAIRED tag — if it judged the raw one, this is the bug");
  assert.equal(isRegisterReviewItem(row), true, "the row must reach the register, not be discarded");
});
