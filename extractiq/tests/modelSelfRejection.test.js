// Model self-rejection tests — the 2026-07-14 hard-delete bug.
//
// THE BUG: `validationSchema` gives the LLM a free-text `rejectedReason`. rowAssembly merged the
// model's string into the SAME field as the deterministic gate's, and isRegisterReviewItem drops any
// row with a non-empty `rejectedReason`. So any sentence the model wrote there silently deleted the
// row — no confidence check, no tag check, no log, no reviewer visibility.
//
// Measured on the ground-truth document: comparing a healthy run (75 rows) to a collapsed run (29
// rows) on IDENTICAL input, 36 candidates were deleted purely by this string. 17 were byte-identical
// to the healthy run in every other field. 33 were deleted while the model rated them >=85% confident
// WITH a valid tag. 28 were real components in the ground-truth register. All 36 were category
// `unknown` — where 26 of 32 true positives live.
//
// THE RULE THESE TESTS PIN:
//   Only the DETERMINISTIC gate (validation.js) may delete a row.
//   The model's doubt is ADVISORY: it routes to needs_attention so a human decides.
//
// The model's "No readable register item type is visible" is a complaint about TYPE LEGIBILITY, not
// about register membership. Those are different claims. On these drawings type-illegibility is
// normal — the ground-truth register itself has 16 rows a human logged with Tag = N/A.

import assert from "node:assert/strict";
import test from "node:test";
import { assembleValidatedRow } from "../server/lib/stages/rowAssembly.js";
import { isRegisterReviewItem } from "../server/lib/pipeline.js";

const page = { pageNumber: 1, width: 1000, height: 1000 };

// A clean deterministic gate result: the row passed every objective check.
const passingGate = { ok: true, bbox: { x: 1, y: 1, width: 10, height: 10 }, reviewStatus: "pending_review", rejectedReason: "" };
// The deterministic gate REJECTING: this is authoritative and may delete.
const failingGate = { ok: false, bbox: { x: 1, y: 1, width: 10, height: 10 }, reviewStatus: "needs_attention", rejectedReason: "empty_tag, low_confidence" };

const aiResult = (over = {}) => ({
  category: "unknown",
  tag: "360.1.RB.585",
  description: "ball valve",
  evidenceText: "360.1.RB.585",
  confidence: 95,
  needsReview: false,
  rejectedReason: "",
  ...over
});

const build = (ai, gate = passingGate) =>
  assembleValidatedRow({ aiResult: ai, page, validation: gate, documentId: "doc-1", ids: {} });

// ── THE REGRESSION TEST FOR THE BUG ───────────────────────────────────────────────────────────
// This is the exact row the collapsed run destroyed: category `unknown`, tag 360.1.RB.585 (a REAL
// component in the ground-truth register), confidence 95 — deleted by a sentence.
test("REGRESSION: high confidence + valid tag + model self-rejection => needs_attention, NOT deleted", () => {
  const row = build(aiResult({ rejectedReason: "No readable register item type is visible." }));

  assert.equal(isRegisterReviewItem(row), true, "row must SURVIVE into the register");
  assert.equal(row.reviewStatus, "needs_attention", "must be flagged for a human, not silently kept or dropped");
  assert.equal(row.rejectedReason, "", "the model may NOT populate the authoritative delete field");
  assert.equal(row.modelRejectionNote, "No readable register item type is visible.", "the model's doubt must be preserved for the reviewer");
  assert.equal(row.tag, "360.1.RB.585", "the tag must be untouched");
  assert.equal(row.confidence, 95);
});

test("the contradiction is flagged explicitly: conf>=85 + valid tag + self-rejection", () => {
  const row = build(aiResult({ rejectedReason: "No readable register item type is visible." }));
  assert.equal(row.modelContradiction, true);
});

test("a LOW-confidence self-rejection is not a contradiction, but still is not deleted", () => {
  const row = build(aiResult({ confidence: 70, rejectedReason: "Text is too noisy to validate." }));
  assert.equal(row.modelContradiction, false, "no contradiction: the model is not claiming confidence");
  assert.equal(isRegisterReviewItem(row), true, "but the model still may not delete it — only the gate may");
  assert.equal(row.reviewStatus, "needs_attention");
});

test("a self-rejection with NO tag is not a contradiction (nothing to contradict)", () => {
  const row = build(aiResult({ tag: "", rejectedReason: "Nothing legible here." }));
  assert.equal(row.modelContradiction, false);
});

// ── THE DETERMINISTIC GATE REMAINS AUTHORITATIVE ──────────────────────────────────────────────
test("the deterministic gate CAN still delete a row — that authority is unchanged", () => {
  const row = build(aiResult({ tag: "", confidence: 40 }), failingGate);
  assert.equal(row.rejectedReason, "empty_tag, low_confidence");
  assert.equal(isRegisterReviewItem(row), false, "gate rejections still remove the row");
});

test("gate rejection wins even when the model was happy", () => {
  const row = build(aiResult({ rejectedReason: "" }), failingGate);
  assert.equal(isRegisterReviewItem(row), false);
});

// ── THE HAPPY PATH IS UNCHANGED ───────────────────────────────────────────────────────────────
test("a clean row with no model doubt still passes straight through", () => {
  const row = build(aiResult());
  assert.equal(isRegisterReviewItem(row), true);
  assert.equal(row.reviewStatus, "pending_review", "no doubt => no reviewer flag");
  assert.equal(row.modelRejectionNote, "");
  assert.equal(row.modelContradiction, false);
});

test("aiResult.needsReview still routes to needs_attention", () => {
  const row = build(aiResult({ needsReview: true }));
  assert.equal(row.reviewStatus, "needs_attention");
  assert.equal(isRegisterReviewItem(row), true);
});
