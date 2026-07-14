import test from "node:test";
import assert from "node:assert/strict";
import { isDuplicateDetection, mergeDuplicateDetections } from "../server/lib/duplicateMerge.js";

test("mergeDuplicateDetections keeps highest confidence and preserves source tile IDs", () => {
  const merged = mergeDuplicateDetections([
    {
      id: "a",
      pageNumber: 1,
      category: "instrument",
      tag: "PI101",
      confidence: 70,
      sourceTileId: "tile-a",
      bbox: { x: 100, y: 100, width: 80, height: 30 }
    },
    {
      id: "b",
      pageNumber: 1,
      category: "instrument",
      tag: "PI101",
      confidence: 92,
      sourceTileId: "tile-b",
      bbox: { x: 105, y: 102, width: 80, height: 30 }
    }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "b");
  assert.deepEqual(merged[0].sourceTileIds.sort(), ["tile-a", "tile-b"]);
});

test("mergeDuplicateDetections keeps different categories separate", () => {
  const merged = mergeDuplicateDetections([
    { pageNumber: 1, category: "instrument", tag: "PI101", confidence: 80, bbox: { x: 0, y: 0, width: 20, height: 20 } },
    { pageNumber: 1, category: "valve", tag: "PI101", confidence: 82, bbox: { x: 0, y: 0, width: 20, height: 20 } }
  ]);
  assert.equal(merged.length, 2);
});

// ---------------------------------------------------------------------------------------
// Regression: the text-box vs symbol-box duplicate class (CHANGELOG 2026-07-12).
//
// These bboxes are REAL — copied verbatim from the 01067 register, not invented. Both pairs
// are one physical element detected twice with different box SHAPES: a wide OCR text strip and
// a squarer symbol/annotation box. Their IoU tops out at 0.13-0.17, and their containment is
// 0.27-0.40, so BOTH the 0.45 IoU floor and the earlier 0.5 containment floor missed them
// entirely — the "fix" for this class never fired on a single real pair, and the scorer used a
// different definition of duplicate so the metric could not reveal it.
//
// The rule that must hold: same tag + same category + boxes that INTERSECT = one element.
// Same tag at DISJOINT positions = a line label repeated along a pipe run, and must survive.
// ---------------------------------------------------------------------------------------

const REAL_50_0_AB_037_TEXT_STRIP = { pageNumber: 1, category: "annotation", tag: "50.0.AB.037", confidence: 80, bbox: { x: 352, y: 1061, width: 394, height: 51 } };
const REAL_50_0_AB_037_BLOCK = { pageNumber: 1, category: "annotation", tag: "50.0.AB.037", confidence: 90, bbox: { x: 588, y: 1061, width: 245, height: 144 } };
const REAL_VF_012_LOWER = { pageNumber: 1, category: "valve", tag: "007102.230.0.VF.012.1506.AS1.N", confidence: 90, bbox: { x: 282, y: 765, width: 293, height: 114 } };
const REAL_VF_012_UPPER = { pageNumber: 1, category: "valve", tag: "007102.230.0.VF.012.1506.AS1.N", confidence: 85, bbox: { x: 319, y: 626, width: 256, height: 174 } };

test("real duplicate pair: a wide OCR text strip and a squarer block for the same tag are ONE element", () => {
  // 50.0.AB.037 — IoU 0.170, containment 0.401. Missed by both the 0.45 IoU and 0.5 containment floors.
  assert.equal(isDuplicateDetection(REAL_50_0_AB_037_TEXT_STRIP, REAL_50_0_AB_037_BLOCK), true);
  assert.equal(mergeDuplicateDetections([REAL_50_0_AB_037_TEXT_STRIP, REAL_50_0_AB_037_BLOCK]).length, 1);
});

test("real duplicate pair: overlapping same-tag valve boxes are ONE element", () => {
  // 007102.230.0.VF.012... — IoU 0.130, containment 0.268. Below every previous floor.
  assert.equal(isDuplicateDetection(REAL_VF_012_LOWER, REAL_VF_012_UPPER), true);
  assert.equal(mergeDuplicateDetections([REAL_VF_012_LOWER, REAL_VF_012_UPPER]).length, 1);
});

test("a line label repeated along a pipe run is NOT merged — disjoint boxes must survive", () => {
  // The over-merge hazard. Same tag, same category, but the boxes do not intersect at all
  // (containment 0.0), so these are two legitimate labels on one run, not one element twice.
  const left = { pageNumber: 1, category: "pipeline", tag: "50.0.AB.037", confidence: 90, bbox: { x: 100, y: 100, width: 300, height: 40 } };
  const right = { pageNumber: 1, category: "pipeline", tag: "50.0.AB.037", confidence: 90, bbox: { x: 900, y: 700, width: 300, height: 40 } };
  assert.equal(isDuplicateDetection(left, right), false);
  assert.equal(mergeDuplicateDetections([left, right]).length, 2);
});

test("boxes that merely graze are not merged — the floor is above zero for a reason", () => {
  const left = { pageNumber: 1, category: "valve", tag: "V-1", confidence: 90, bbox: { x: 0, y: 0, width: 100, height: 100 } };
  const right = { pageNumber: 1, category: "valve", tag: "V-1", confidence: 90, bbox: { x: 98, y: 98, width: 100, height: 100 } };
  assert.equal(isDuplicateDetection(left, right), false);
});
