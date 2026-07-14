// Regression tests for the multi-run review agreement seam.
//
// THE BUG THESE EXIST TO PREVENT (it shipped once; see CHANGELOG 2026-07-12):
// Agreement was compiled over every validated row, including rows that validation had
// REJECTED. The model answers nearly every candidate on every run, so the raw candidate-id
// set is near-identical run to run — which made every row unanimous BY CONSTRUCTION. A live
// N=3 run returned 69 of 69 rows at 3/3 with zero disagreement, on a document the K=8 sweep
// had already shown to be badly unstable. It does not fail loudly; it produces a wall of
// green "3/3" badges and hands them to a reviewer as evidence the extraction is trustworthy.
//
// The nondeterminism does not live in WHICH CANDIDATES THE MODEL ANSWERS. It lives in WHICH
// ROWS SURVIVE VALIDATION. So agreement must only ever be measured over register-eligible
// rows — the population the reviewer actually sees, and the one the sweep was calibrated on.
//
// These tests pin that. If isRegisterReviewItem is later widened to admit rejected rows, or
// if the filter is dropped from the compile path, these fail instead of the signal rotting.
import test from "node:test";
import assert from "node:assert/strict";
import { compileEligibleReviewRuns, isRegisterReviewItem } from "../server/lib/pipeline.js";

const row = (candidateId, overrides = {}) => ({
  id: `v-${candidateId}-${overrides.reviewStatus || "pending_review"}`,
  candidateId,
  tag: `TAG-${candidateId}`,
  category: "valve",
  confidence: 90,
  reviewStatus: "pending_review",
  bbox: { x: 0, y: 0, width: 10, height: 10 },
  ...overrides
});

// A row the model returned but validation threw out. The model still echoed its candidate id,
// so it is present in every run's raw output — which is exactly what used to fake unanimity.
const rejected = (candidateId) => row(candidateId, { rejectedReason: "blank_crop", reviewStatus: "rejected" });

test("rejected rows do not inflate agreement — a candidate rejected in 2 of 3 runs is a MINORITY row, not unanimous", () => {
  // Arrange: candidate "c1" is answered by the model in all three runs, but only SURVIVES
  // validation in one. Compiling over raw output would call this 3/3 unanimous. It is 1/3.
  const passes = [
    [row("c1"), row("c2")],
    [rejected("c1"), row("c2")],
    [rejected("c1"), row("c2")]
  ];

  // Act
  const compiled = compileEligibleReviewRuns(passes);

  // Assert
  const c1 = compiled.find((item) => item.candidateId === "c1");
  assert.ok(c1, "c1 survived validation in one run, so it must still reach the register");
  assert.equal(c1.runsValidated, 1, "c1 survived exactly 1 of 3 runs");
  assert.equal(c1.runsTotal, 3);
  assert.equal(c1.agreementLevel, "low", "1/3 is a minority row — the exact signal the bug erased");
  assert.notEqual(c1.agreementLevel, "high", "REGRESSION: rejected rows are inflating agreement to unanimous");
  assert.equal(c1.reviewStatus, "needs_attention", "low agreement must be put in front of a human");

  const c2 = compiled.find((item) => item.candidateId === "c2");
  assert.equal(c2.runsValidated, 3, "c2 genuinely survived every run");
  assert.equal(c2.agreementLevel, "high");
});

test("a candidate rejected in EVERY run is absent from the register entirely — not a 3/3 row", () => {
  // The failure mode at its purest: the model answered "c1" three times, so the naive compile
  // sees it three times and stamps it unanimous — a fabricated row wearing a perfect badge.
  const passes = [
    [rejected("c1"), row("c2")],
    [rejected("c1"), row("c2")],
    [rejected("c1"), row("c2")]
  ];

  const compiled = compileEligibleReviewRuns(passes);

  assert.equal(
    compiled.find((item) => item.candidateId === "c1"),
    undefined,
    "REGRESSION: a row rejected by validation in all 3 runs is being compiled as a register row"
  );
  assert.equal(compiled.length, 1, "only the genuinely-surviving candidate reaches the register");
});

test("agreement reflects survival, so bands must SPREAD rather than be unanimous by construction", () => {
  // Mirrors the shape of the live 01067 sweep: the same candidate set is answered every run,
  // but a different subset survives each time. The compiled bands must therefore spread.
  const passes = [
    [row("c1"), row("c2"), rejected("c3")],
    [row("c1"), rejected("c2"), row("c3")],
    [row("c1"), rejected("c2"), rejected("c3")]
  ];

  const compiled = compileEligibleReviewRuns(passes);
  const levels = compiled.reduce((counts, item) => ({ ...counts, [item.agreementLevel]: (counts[item.agreementLevel] || 0) + 1 }), {});

  assert.equal(levels.high, 1, "c1 survived all 3 runs");
  assert.equal(levels.low, 2, "c2 and c3 each survived only 1 of 3 runs");
  assert.equal(
    compiled.every((item) => item.agreementLevel === "high"),
    false,
    "REGRESSION: every row is unanimous — agreement has collapsed into a meaningless wall of green"
  );
});

// Guards the filter's DEFINITION, not just its use. The compile is only as honest as this
// predicate: widen it to admit rejected rows and the bug returns silently through the back
// door, with the compile path itself looking untouched.
test("isRegisterReviewItem excludes rejected rows — widening it would silently restore the bug", () => {
  assert.equal(isRegisterReviewItem(row("c1")), true, "a pending row is register-eligible");
  assert.equal(isRegisterReviewItem(row("c1", { reviewStatus: "needs_attention" })), true);
  assert.equal(isRegisterReviewItem(row("c1", { reviewStatus: "approved" })), true);

  assert.equal(
    isRegisterReviewItem(rejected("c1")),
    false,
    "REGRESSION: rejected rows are register-eligible again — multi-run agreement is now inflated"
  );
  assert.equal(
    isRegisterReviewItem(row("c1", { rejectedReason: "blank_crop" })),
    false,
    "a rejectedReason alone disqualifies a row, whatever its reviewStatus says"
  );
});
