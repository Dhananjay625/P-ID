import test from "node:test";
import assert from "node:assert/strict";
import { isBbox, isCandidate, isAiResult } from "../server/lib/stages/contracts.js";
import { assembleValidatedRow } from "../server/lib/stages/rowAssembly.js";
import { generateCandidates } from "../server/lib/candidates.js";
import { validateExtractionResult } from "../server/lib/validation.js";
import { mergeDuplicateDetections } from "../server/lib/duplicateMerge.js";

const page = { documentId: "doc-1", pageNumber: 1, imageWidth: 2807, imageHeight: 1985 };

// ---------------------------------------------------------------------------
// Contract guards
// ---------------------------------------------------------------------------

test("contract guards accept conforming shapes and reject malformed ones", () => {
  assert.equal(isBbox({ x: 1, y: 2, width: 3, height: 4 }), true);
  assert.equal(isBbox({ x: 1, y: 2 }), false);
  assert.equal(isCandidate({ id: "c1", cleanedText: "PI101", candidateType: "instrument_label", bbox: { x: 0, y: 0, width: 5, height: 5 } }), true);
  assert.equal(isCandidate({ id: "c1" }), false);
  assert.equal(isAiResult({ category: "valve", tag: "XV101", bbox: { x: 0, y: 0, width: 5, height: 5 }, confidence: 90 }), true);
  assert.equal(isAiResult({ category: "valve" }), false);
});

// ---------------------------------------------------------------------------
// Row-assembly stage in isolation (no DB, no live model)
// ---------------------------------------------------------------------------

const okValidation = { ok: true, bbox: { x: 10, y: 10, width: 40, height: 20 }, reviewStatus: "pending_review", rejectedReason: "" };

test("assembleValidatedRow: an ok, non-review result becomes a pending_review row", () => {
  const row = assembleValidatedRow({
    aiResult: { id: "c1", category: "valve", tag: "XV101", description: "d", bbox: {}, evidenceText: "XV101", confidence: 90, needsReview: false, rejectedReason: "", sourceTileId: "tile-a" },
    page, validation: okValidation, documentId: "doc-1", ids: { valId: "val-1", aiResultId: "ai-1" }
  });
  assert.equal(row.reviewStatus, "pending_review");
  assert.equal(row.id, "val-1");
  assert.equal(row.aiResultId, "ai-1");
  assert.equal(row.documentId, "doc-1");
  assert.equal(row.bbox, okValidation.bbox); // clamped box from validation, not the model's
  assert.deepEqual(row.sourceTileIds, ["tile-a"]);
});

test("assembleValidatedRow: a failed validation forces needs_attention and merges reasons", () => {
  const row = assembleValidatedRow({
    aiResult: { id: "c2", category: "instrument", tag: "", description: "", bbox: {}, evidenceText: "x", confidence: 78, needsReview: false, rejectedReason: "" },
    page,
    validation: { ok: false, bbox: { x: 0, y: 0, width: 10, height: 10 }, reviewStatus: "needs_attention", rejectedReason: "empty_tag" },
    documentId: "doc-1", ids: { valId: "v", aiResultId: "a" }
  });
  assert.equal(row.reviewStatus, "needs_attention");
  assert.match(row.rejectedReason, /empty_tag/);
});

test("assembleValidatedRow: model needsReview overrides an otherwise-clean row; methane falls back", () => {
  const row = assembleValidatedRow({
    aiResult: { id: "c3", category: "valve", tag: "XV101", description: "d", bbox: {}, evidenceText: "XV101", confidence: 95, needsReview: true, rejectedReason: "" },
    page, validation: okValidation, documentId: "doc-1", ids: {}
  });
  assert.equal(row.reviewStatus, "needs_attention");
  assert.equal(row.methaneRelevance, "Unclear");
  assert.equal(row.methaneReasoning, "");
});

// ---------------------------------------------------------------------------
// Whole chain, each stage run independently with fixture data + a STUB AI stage
// (proves the pipeline stages compose without a DB or a live model call).
// ---------------------------------------------------------------------------

test("candidate -> validate -> assemble -> dedupe chain runs on fixtures, no live call", () => {
  const ocr = [
    { id: "o1", documentId: "doc-1", pageNumber: 1, cleanedText: "007102.550.0.RB.038", confidence: 0.95, bbox: { x: 500, y: 640, width: 220, height: 24 } },
    { id: "o2", documentId: "doc-1", pageNumber: 1, cleanedText: "007102.550.0.RB.038", confidence: 0.90, bbox: { x: 505, y: 642, width: 218, height: 24 } }
  ];
  // Stage: candidate generation
  const candidates = generateCandidates(ocr, { page });
  assert.ok(candidates.length >= 1);
  assert.ok(candidates.every(isCandidate));

  // Stage: LLM validation — STUBBED (echo each candidate as a confident result).
  const aiResults = candidates.map((c) => ({
    id: c.id, category: "pipeline", tag: c.cleanedText, description: "", bbox: c.bbox,
    evidenceText: c.cleanedText, confidence: 90, needsReview: false, rejectedReason: "", sourceTileId: c.sourceTileId
  }));
  assert.ok(aiResults.every(isAiResult));

  // Stage: deterministic validation + row assembly
  const validated = aiResults.map((r) => assembleValidatedRow({
    aiResult: r, page,
    validation: validateExtractionResult(r, page, { ocrResults: ocr }),
    documentId: "doc-1", ids: { valId: `val-${r.id}`, aiResultId: `ai-${r.id}` }
  }));
  assert.ok(validated.length >= 1);

  // Stage: dedupe — the two near-identical detections collapse to one row.
  const merged = mergeDuplicateDetections(validated);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].tag, "007102.550.0.RB.038");
});
