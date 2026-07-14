import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfidenceScore } from "../server/lib/confidence.js";

test("normalizes PaddleOCR decimal confidence into percentage points", () => {
  assert.equal(normalizeConfidenceScore(0.97), 97);
  assert.equal(normalizeConfidenceScore("0.42"), 42);
});

test("keeps percentage confidence and clamps invalid ranges", () => {
  assert.equal(normalizeConfidenceScore(87), 87);
  assert.equal(normalizeConfidenceScore(120), 100);
  assert.equal(normalizeConfidenceScore(-5), 0);
});
