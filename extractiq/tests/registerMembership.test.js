// Register-membership tests.
//
// Ground truth (2026-07-14, doc DOC-EXAMPLE) established that a register row is
// ALWAYS an inline piping component — Source type F / V / Vi / Vs (flange, valve,
// valve-instrument, valve-safety). All 103 rows of the manager's register are one of those
// four. Notes, title-block text, drawing/document references, line numbers and equipment
// items are never rows: equipment appears in the `Reference equipment` COLUMN, not as a row.
//
// These tests pin that rule. The cases below are drawn from real Path B false positives on
// that document, plus the true positives that must survive.

import assert from "node:assert/strict";
import test from "node:test";
import { isRegisterComponent, nonRegisterReason } from "../server/lib/registerMembership.js";

const row = (over = {}) => ({ category: "valve", tag: "360.1.RB.443", reviewStatus: "pending_review", ...over });

test("keeps real inline components", () => {
  assert.equal(isRegisterComponent(row({ category: "valve", tag: "360.1.RB.443" })), true);
  assert.equal(isRegisterComponent(row({ category: "instrument", tag: "360.1.PIT.066" })), true);
});

// THE REGRESSION GUARD THAT MATTERS.
// 26 of 32 true positives on the ground-truth document were classified `unknown` — the
// category classifier is miscalibrated and puts real valves there. Dropping `unknown` looks
// tempting for precision and would have destroyed recall (0.349 -> 0.070). Never do it.
test("keeps `unknown` rows — the classifier puts most REAL components there", () => {
  assert.equal(isRegisterComponent(row({ category: "unknown", tag: "360.1.RB.575" })), true);
});

test("drops note labels", () => {
  for (const tag of ["NOTE9", "NOTE 11", "NOTE4"]) {
    assert.equal(isRegisterComponent(row({ category: "annotation", tag })), false, tag);
  }
  assert.equal(nonRegisterReason(row({ category: "annotation", tag: "NOTE9" })), "non-register category: annotation");
});

test("drops title-block fragments", () => {
  assert.equal(isRegisterComponent(row({ category: "title_block", tag: "SCALE | REV. | REV." })), false);
});

test("drops equipment — it is a COLUMN (Reference equipment), never a row", () => {
  assert.equal(isRegisterComponent(row({ category: "equipment", tag: "01.360.1.H.001A/B" })), false);
});

test("drops pipelines — the register lists components, not lines", () => {
  assert.equal(isRegisterComponent(row({ category: "pipeline", tag: "51-PG-360-1-012" })), false);
});

// Junk SHAPES, not a blocklist of literal strings from one document. A tag that survives the
// category gate can still be self-evidently not a component.
test("drops junk tag shapes even when the category looks plausible", () => {
  const cases = [
    ["NOTE9", "note label"],
    ["OC-00318", "document/MOC reference"],
    ["MOC-00318", "document/MOC reference"],
    ["51-PG-360-1-012-T", "line number"],
    ["SCALE | REV.", "title-block text"]
  ];
  for (const [tag, why] of cases) {
    assert.equal(isRegisterComponent(row({ category: "unknown", tag })), false, tag);
    assert.match(nonRegisterReason(row({ category: "unknown", tag })), new RegExp(why));
  }
});

test("drops rows with no tag at all", () => {
  assert.equal(isRegisterComponent(row({ tag: "" })), false);
  assert.equal(isRegisterComponent(row({ tag: null })), false);
});

test("a real tag that merely CONTAINS a junk-ish substring is kept", () => {
  // Guards against an over-greedy regex: these are legitimate component tags.
  assert.equal(isRegisterComponent(row({ category: "valve", tag: "360.1.RB.586" })), true);
  assert.equal(isRegisterComponent(row({ category: "instrument", tag: "360.1.TIT.041" })), true);
});
