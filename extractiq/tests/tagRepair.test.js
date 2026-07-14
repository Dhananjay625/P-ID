// OCR tag-repair tests.
//
// Path B emits tags that are real components corrupted by OCR (measured 2026-07-14: 17 of 52
// false positives on the ground-truth document). Four corruption classes were observed:
//
//   1. a DN value fused onto the front:   "20.360.1.PG.051"       -> 360.1.PG.051
//   2. a DN value fused onto the serial:  "360.1.RB.58620"        -> 360.1.RB.586
//   3. OCR character confusion in code:   "360.1.R8.577"          -> 360.1.RB.577
//   4. a duplicated system prefix:        "360.1.60.1.TIT.052"    -> 360.1.TIT.052
//
// THE RULE THAT KEEPS THIS HONEST: a repair is accepted only if the result matches the plant
// TAG GRAMMAR. It is never accepted because it matches a known tag. Snapping OCR noise to the
// nearest entry in the manager's register would fit the answer key and make every downstream
// precision number meaningless. The grammar is a spec input (like the Kimray guide); the tag
// list is the answer key. We use the first and never the second.

import assert from "node:assert/strict";
import test from "node:test";
import { repairTag, matchesTagGrammar } from "../server/lib/tagRepair.js";

test("grammar accepts the two real tag shapes and rejects noise", () => {
  assert.equal(matchesTagGrammar("360.1.RB.443"), true);   // NNN.N.CODE.NNN
  assert.equal(matchesTagGrammar("360.1.209"), true);      // NNN.N.NNN (flange style)
  assert.equal(matchesTagGrammar("360.1.RB.58620"), false);
  assert.equal(matchesTagGrammar("NOTE9"), false);
  assert.equal(matchesTagGrammar("SCALE | REV."), false);
});

test("class 1 — strips a DN fused onto the front", () => {
  assert.equal(repairTag("20.360.1.PG.051").tag, "360.1.PG.051");
  assert.equal(repairTag("25.FL.360.1.RB.577").tag, "360.1.RB.577");
});

test("class 2 — strips a DN fused onto the serial", () => {
  assert.equal(repairTag("360.1.RB.58620").tag, "360.1.RB.586");
  assert.equal(repairTag("360.1.RB.58650").tag, "360.1.RB.586");
});

test("class 3 — fixes OCR character confusion inside the function code only", () => {
  assert.equal(repairTag("360.1.R8.577").tag, "360.1.RB.577");   // 8 -> B
  assert.equal(repairTag("360.1.T1T.052").tag, "360.1.TIT.052"); // 1 -> I
});

test("class 4 — collapses a duplicated system prefix", () => {
  assert.equal(repairTag("360.1.60.1.TIT.052").tag, "360.1.TIT.052");
});

test("digits in the SERIAL are never 'confusion-repaired' — they are data, not letters", () => {
  // 443 must not become 44B or similar. Confusion mapping applies to the code segment only.
  assert.equal(repairTag("360.1.RB.443").tag, "360.1.RB.443");
  assert.equal(repairTag("360.1.RB.808").tag, "360.1.RB.808");
});

test("an already-valid tag is returned untouched and unrepaired", () => {
  const r = repairTag("360.1.RB.443");
  assert.equal(r.tag, "360.1.RB.443");
  assert.equal(r.repaired, false);
});

// THE ANTI-OVERFIT GUARD.
// A string that cannot be made grammar-valid is returned AS-IS, not snapped to anything.
// repairTag has no access to the register and must never acquire one.
test("unrepairable noise is returned unchanged, never guessed at", () => {
  for (const junk of ["NOTE9", "SCALE | REV.", "A51300", "041.YI.042.Y1.041.YA.043.360.TT"]) {
    const r = repairTag(junk);
    assert.equal(r.tag, junk, junk);
    assert.equal(r.repaired, false, junk);
  }
});

test("a repair that would need MORE than the known corruption classes is refused", () => {
  // Not a DN, not a confusion, not a duplicated prefix — do not invent a tag.
  const r = repairTag("360.1.RB.5");
  assert.equal(r.repaired, false);
});
