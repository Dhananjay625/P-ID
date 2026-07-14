import test from "node:test";
import assert from "node:assert/strict";
import { validateExtractionResult, isAllowedTag } from "../server/lib/validation.js";
import { mergeDuplicateDetections } from "../server/lib/duplicateMerge.js";
import { classifyPageRegions, pointInZones } from "../server/lib/regionClassification.js";
import { generateCandidates } from "../server/lib/candidates.js";

// These tests pin the four 2026-07-11 Path B fixes using REAL examples pulled
// from the diagnosis (actual empty-tag echoes, actual rejected Client tags, actual
// missed duplicate pairs, actual junk circles in notes/title regions).

const page01067 = { imageWidth: 2807, imageHeight: 1985, pageNumber: 1 };

// ---------------------------------------------------------------------------
// Fix 1 — empty-tag validation gate
// ---------------------------------------------------------------------------

test("Fix1: a tag-bearing row with an empty tag is rejected (empty_tag)", () => {
  // The temp-0 rerun's 43 surviving 01067 false positives were instrument-circle
  // echoes returned with an empty tag at confidence >= 65 — they passed every
  // gate before this fix.
  const evidence = "ISSUED FOR HAZOP";
  const result = validateExtractionResult({
    category: "instrument",
    tag: "",
    bbox: { x: 99, y: 427, width: 107, height: 106 },
    evidenceText: evidence,
    confidence: 78
  }, page01067, { ocrResults: [{ cleanedText: evidence, bbox: { x: 99, y: 427, width: 107, height: 106 } }] });
  assert.equal(result.ok, false);
  assert.match(result.rejectedReason, /empty_tag/);
});

test("Fix1: unknown-category empty-tag junk is also rejected", () => {
  const result = validateExtractionResult({
    category: "unknown",
    tag: "   ",
    bbox: { x: 168, y: 1811, width: 107, height: 107 },
    evidenceText: "KBI SSA SAL",
    confidence: 90
  }, page01067, { ocrResults: [{ cleanedText: "KBI SSA SAL", bbox: { x: 168, y: 1811, width: 107, height: 107 } }] });
  assert.equal(result.ok, false);
  assert.match(result.rejectedReason, /empty_tag/);
});

test("Fix1: annotations legitimately carry no tag and are NOT rejected for it", () => {
  const evidence = "TO ATMOSPHERE AT SAFE LOCATION";
  const result = validateExtractionResult({
    category: "annotation",
    tag: "",
    bbox: { x: 80, y: 1600, width: 300, height: 40 },
    evidenceText: evidence,
    confidence: 90
  }, page01067, { ocrResults: [{ cleanedText: evidence, bbox: { x: 80, y: 1600, width: 300, height: 40 } }] });
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.rejectedReason, /empty_tag/);
});

// ---------------------------------------------------------------------------
// Fix 2 — tag regex widened to Client grammar (test BOTH directions)
// ---------------------------------------------------------------------------

test("Fix2: real Client tags the old regex rejected are now accepted", () => {
  // Actual high-confidence tags rejected as invalid_tag_pattern in the diagnosis.
  const realTags = [
    "007102.550.0.PB.001.A/B",   // condensate return pumps, train suffix
    "007102.550.0.PB.001.A",     // single-train form
    "007102.470.0.EE.001/002",   // slash-dual tag
    "007102.550.0.DC.001.1\"",   // size suffix
    "007102.190.0.AG.005.5\"",   // size suffix
    "02.550.0.SDV.292",          // short leading number
    "2.470.0.EE.002"             // 1-digit leading number
  ];
  for (const tag of realTags) {
    assert.equal(isAllowedTag(tag), true, `expected real tag accepted: ${tag}`);
  }
});

test("Fix2: junk the old regex correctly rejected stays rejected (no new junk)", () => {
  // Real garbled/junk candidates — a looser regex must not start admitting these.
  const junk = [
    "instrument_circle",        // detector placeholder
    "detected symbol",          // detector placeholder
    "50(2)550.0.RB.023)",       // parentheses / malformed OCR
    "FROM PIG LAUNCHER 007102", // prose with spaces
    "13.DELETED",               // notes-list fragment (letter code > 5 chars)
    "007102.550.0",             // bare dotted number, no letter code
    "23/09/21"                  // revision date
  ];
  for (const value of junk) {
    assert.equal(isAllowedTag(value), false, `expected junk rejected: ${value}`);
  }
});

// ---------------------------------------------------------------------------
// Fix 3 — duplicate-merge geometry (text-box vs symbol-box)
// ---------------------------------------------------------------------------

test("Fix3: same-tag text-box + symbol-box duplicate now merges (real 01067 pair)", () => {
  // 007102.550.0.XX.001 — wide OCR text box vs square symbol box, IoU ~0.26.
  const merged = mergeDuplicateDetections([
    { id: "text", pageNumber: 1, category: "equipment", tag: "007102.550.0.XX.001", confidence: 90, bbox: { x: 1511, y: 53, width: 329, height: 105 } },
    { id: "sym", pageNumber: 1, category: "equipment", tag: "007102.550.0.XX.001", confidence: 70, bbox: { x: 1570, y: 66, width: 99, height: 98 } }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "text"); // higher confidence wins
});

test("Fix3: the same tag repeated at genuinely different positions is NOT merged", () => {
  // 50.0.AB.037 appears along a line run — different placements, zero overlap.
  const merged = mergeDuplicateDetections([
    { id: "a", pageNumber: 1, category: "pipeline", tag: "50.0.AB.037", confidence: 80, bbox: { x: 685, y: 951, width: 107, height: 106 } },
    { id: "b", pageNumber: 1, category: "pipeline", tag: "50.0.AB.037", confidence: 80, bbox: { x: 352, y: 1061, width: 394, height: 51 } }
  ]);
  assert.equal(merged.length, 2);
});

// ---------------------------------------------------------------------------
// Fix 4 — region-based suppression of junk circles
// ---------------------------------------------------------------------------

// Fixture resembling 01067: a numbered notes block (bottom-left), a title/
// revision cluster (bottom-right), and a real instrument tag in the drawing body.
const notesOcr = [
  { id: "n1", cleanedText: "1. TO ATMOSPHERE AT SAFE LOCATION", bbox: { x: 80, y: 1600, width: 380, height: 22 } },
  { id: "n2", cleanedText: "2. BIRD SCREEN", bbox: { x: 80, y: 1630, width: 200, height: 22 } },
  { id: "n3", cleanedText: "13. DELETED", bbox: { x: 80, y: 1700, width: 180, height: 22 } },
  { id: "n4", cleanedText: "16. NOTE", bbox: { x: 80, y: 1760, width: 160, height: 22 } },
  { id: "n5", cleanedText: "9. PULSATION DAMPENERS TO BE", bbox: { x: 80, y: 1810, width: 340, height: 22 } }
];
const titleOcr = [
  { id: "t1", cleanedText: "ISSUED FOR HAZOP", bbox: { x: 1700, y: 1820, width: 260, height: 22 } },
  { id: "t2", cleanedText: "DRAFTED CHECKED APPROVED", bbox: { x: 1700, y: 1850, width: 320, height: 22 } },
  { id: "t3", cleanedText: "REV DATE DESCRIPTION", bbox: { x: 1700, y: 1880, width: 300, height: 22 } },
  { id: "t4", cleanedText: "Client DRAWING No DOC-01067", bbox: { x: 1700, y: 1910, width: 360, height: 22 } }
];
const bodyOcr = [
  { id: "b1", cleanedText: "007102.550.0.RB.038", bbox: { x: 500, y: 640, width: 200, height: 22 } }
];

test("Fix4: classifyPageRegions finds notes and title zones from OCR content", () => {
  const { suppressionZones } = classifyPageRegions([...notesOcr, ...titleOcr, ...bodyOcr], page01067);
  const types = suppressionZones.map((z) => z.type).sort();
  assert.deepEqual(types, ["notes", "title_block"]);
  // A point in the notes block is suppressed; a body point is not.
  assert.equal(pointInZones({ x: 120, y: 1710 }, suppressionZones), true);
  assert.equal(pointInZones({ x: 550, y: 650 }, suppressionZones), false);
});

test("Fix4: circles inside notes/title regions never become candidates; body circle survives", () => {
  const ocr = [...notesOcr, ...titleOcr, ...bodyOcr].map((o) => ({
    ...o, documentId: "doc-1", pageNumber: 1, confidence: 0.95
  }));
  const symbolDetections = [
    { type: "instrument_circle", confidence: 62, documentId: "doc-1", pageNumber: 1, bbox: { x: 100, y: 1690, width: 40, height: 40 } }, // in notes
    { type: "instrument_circle", confidence: 62, documentId: "doc-1", pageNumber: 1, bbox: { x: 1750, y: 1860, width: 40, height: 40 } }, // in title
    { type: "instrument_circle", confidence: 62, documentId: "doc-1", pageNumber: 1, bbox: { x: 520, y: 660, width: 40, height: 40 } } // real body instrument
  ];
  const candidates = generateCandidates(ocr, { page: page01067, symbolDetections });
  const symbolCands = candidates.filter((c) => String(c.candidateType).startsWith("symbol_"));
  assert.equal(symbolCands.length, 1, "only the drawing-body circle should survive suppression");
  // The surviving symbol candidate is the body one (near the real tag).
  assert.ok(symbolCands[0].nearbyText.includes("007102.550.0.RB.038"));
});
