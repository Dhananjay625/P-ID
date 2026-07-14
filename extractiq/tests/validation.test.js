import test from "node:test";
import assert from "node:assert/strict";
import { hasOcrEvidence, isAllowedTag, validateCandidateSchema, validateExtractionResult } from "../server/lib/validation.js";

const page = { imageWidth: 1000, imageHeight: 800 };

test("validateCandidateSchema rejects malformed AI output", () => {
  const result = validateCandidateSchema({ id: "x", category: "dragon" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Missing required field|Invalid category/);
});

test("validateCandidateSchema accepts strict candidate output", () => {
  const result = validateCandidateSchema({
    id: "cand-1",
    documentId: "doc-1",
    pageNumber: 1,
    sourceTileId: "tile-1",
    category: "instrument",
    tag: "PI101",
    description: "Pressure indicator",
    bbox: { x: 10, y: 20, width: 60, height: 20 },
    evidenceText: "PI101",
    confidence: 91,
    reasoningShort: "OCR text matches instrument pattern.",
    needsReview: false,
    rejectedReason: ""
  });
  assert.equal(result.ok, true);
});

test("validation rejects invalid and zero-area boxes", () => {
  const result = validateExtractionResult({
    bbox: { x: -1, y: 10, width: 0, height: 10 },
    confidence: 90,
    category: "instrument",
    tag: "PI101",
    evidenceText: "PI101"
  }, page, { ocrResults: [] });
  assert.equal(result.ok, false);
  assert.match(result.rejectedReason, /zero_area_bbox/);
  assert.match(result.rejectedReason, /bbox_outside_page_bounds/);
});

test("validation flags mostly blank crop metrics", () => {
  const result = validateExtractionResult({
    bbox: { x: 10, y: 10, width: 50, height: 20 },
    confidence: 96,
    category: "instrument",
    tag: "PI101",
    evidenceText: "PI101"
  }, page, {
    blankMetrics: { nonWhitePixelPercentage: 0.1, edgeDensity: 0.01, contrast: 2 },
    ocrResults: [{ bbox: { x: 10, y: 10, width: 50, height: 20 }, cleanedText: "PI101" }]
  });
  assert.equal(result.ok, false);
  assert.match(result.rejectedReason, /mostly_blank_crop/);
});

test("OCR evidence matching accepts overlapping matching text", () => {
  assert.equal(hasOcrEvidence({
    bbox: { x: 10, y: 10, width: 50, height: 20 },
    evidenceText: "Visible PI101 label",
    tag: "PI101"
  }, [{
    bbox: { x: 12, y: 12, width: 45, height: 18 },
    cleanedText: "PI101"
  }]), true);
});

test("low confidence is marked for reviewer attention", () => {
  const result = validateExtractionResult({
    bbox: { x: 10, y: 10, width: 50, height: 20 },
    confidence: 40,
    category: "instrument",
    tag: "PI101",
    evidenceText: "PI101"
  }, page, {
    ocrResults: [{ bbox: { x: 10, y: 10, width: 50, height: 20 }, cleanedText: "PI101" }]
  });
  assert.equal(result.ok, false);
  assert.match(result.rejectedReason, /low_confidence/);
});

test("decimal confidence is normalized before validation thresholds", () => {
  const result = validateExtractionResult({
    bbox: { x: 10, y: 10, width: 50, height: 20 },
    confidence: 0.96,
    category: "instrument",
    tag: "PI101",
    evidenceText: "PI101"
  }, page, {
    ocrResults: [{ bbox: { x: 10, y: 10, width: 50, height: 20 }, cleanedText: "PI101" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.reviewStatus, "pending_review");
});

// ---------------------------------------------------------------------------------------
// Regression: run-together OCR fragments must be rejected WITHOUT narrowing TAG_PATTERNS.
//
// TAG_PATTERNS was widened (2026-07-11) to admit Client's real tag grammar and recovered ~52 real
// high-confidence tags — the single cleanest recall win found. The cost was that some OCR junk
// slipped through with it. The fix must therefore be STRUCTURAL: catch the run-together class
// without re-narrowing the regex, or the 52 real tags are lost again.
//
// Both directions are asserted below. Every string here is real — taken from the stored tags in
// the database, not invented.
// ---------------------------------------------------------------------------------------

test("run-together OCR fragments are rejected (the malformed class the widened regex let in)", () => {
  // The confirmed case: two tags fused with no separator. Repeats its own stem "420.0.RB.0".
  assert.equal(isAllowedTag("420.0.RB.013420.0.RB.014"), false);
  // Same class, three tags fused.
  assert.equal(isAllowedTag("420.0.RB.002420.0.RB.011420.0.RB.012"), false);
  // Fused across an over-long digit run: "252007102" is 9 digits; real Client segments cap at 6.
  assert.equal(isAllowedTag("230.0.RB.252007102.150.0.PM.001"), false);
});

test("the real Client tags the regex widening recovered are still accepted", () => {
  // If any of these regress, the ~52-tag recall win has been silently undone.
  assert.equal(isAllowedTag("007102.550.0.PB.001.A/B"), true, "train suffix");
  assert.equal(isAllowedTag("007102.470.0.EE.001/002"), true, "slash-dual");
  assert.equal(isAllowedTag('007102.550.0.DC.001.1"'), true, "size suffix");
  assert.equal(isAllowedTag("007102.230.0.VF.012.1506.AS1.N"), true, "pipe-spec suffix");
  assert.equal(isAllowedTag("420.0.RB.014"), true, "the un-fused half of the malformed case");
});

test("a tag whose pipe-spec code is all letters is NOT mistaken for two tags run together", () => {
  // Guards a REJECTED first attempt at this fix: "a real tag has exactly one letter-code group,
  // so two `.XX.` groups means two tags". That rule is wrong — `.DNV.` here is a PIPE-SPEC code,
  // not a second tag, and the rule would have thrown away real tags. It only looked safe because
  // the other spec codes in the sample (`.AS1.`, `.FD1.`) happen to contain a digit.
  assert.equal(isAllowedTag("007102.190.0.PM.009.450.DNV.P"), true);
});
