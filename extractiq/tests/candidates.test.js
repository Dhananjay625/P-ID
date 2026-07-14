import test from "node:test";
import assert from "node:assert/strict";
import { classifyCandidate, generateCandidates } from "../server/lib/candidates.js";
import { isAllowedTag } from "../server/lib/validation.js";

const baseOcr = {
  id: "ocr-1",
  documentId: "doc-1",
  pageNumber: 1,
  sourceTileId: "tile-1",
  bbox: { x: 10, y: 20, width: 40, height: 12 }
};

test("candidate generation filters standalone notes, numbers, and grid labels", () => {
  const candidates = generateCandidates([
    { ...baseOcr, id: "ocr-note", cleanedText: "NOTE 27", confidence: 0.99 },
    { ...baseOcr, id: "ocr-number", cleanedText: "100.0", confidence: 0.99 },
    { ...baseOcr, id: "ocr-grid", cleanedText: "D", confidence: 0.99 },
    { ...baseOcr, id: "ocr-tag", cleanedText: "(100.0.RB.005)", confidence: 0.97 }
  ]);

  assert.deepEqual(candidates.map((candidate) => candidate.cleanedText), ["100.0.RB.005"]);
  assert.ok(candidates[0].confidence >= 97);
  assert.equal(candidates[0].candidateType, "ocr_grouped_tag");
});

test("wrapped P&ID tags are allowed while standalone abbreviations are ignored", () => {
  assert.equal(isAllowedTag("(100.0.RB.005)"), true);
  assert.equal(isAllowedTag("007102.150.0.PM.002.1506"), true);
  assert.equal(classifyCandidate("ESD"), "unknown_text");
  assert.equal(classifyCandidate("PI101"), "instrument_label");
});

test("candidate generation rejects short spec/grid fragments and long valve notes", () => {
  const candidates = generateCandidates([
    { ...baseOcr, id: "ocr-fs", cleanedText: "FS1", confidence: 0.99 },
    { ...baseOcr, id: "ocr-as", cleanedText: "AS1", confidence: 0.99 },
    { ...baseOcr, id: "ocr-y", cleanedText: "Y01", confidence: 0.99 },
    { ...baseOcr, id: "ocr-x", cleanedText: "X1", confidence: 0.99 },
    { ...baseOcr, id: "ocr-d", cleanedText: "D8", confidence: 0.99 },
    { ...baseOcr, id: "ocr-note-valve", cleanedText: "20. WING AND MASTER VALVE TO CLOSE BEFORE SCSSV", confidence: 0.99 },
    { ...baseOcr, id: "ocr-real", cleanedText: "100.0.RG.251", confidence: 0.99 }
  ], { page: { documentId: "doc-1", pageNumber: 1, imageWidth: 300, imageHeight: 200 } });

  assert.deepEqual(candidates.map((candidate) => candidate.cleanedText), ["100.0.RG.251"]);
});

test("candidate generation groups split OCR fragments into a single tag candidate", () => {
  const candidates = generateCandidates([
    { ...baseOcr, id: "ocr-a", cleanedText: "100.0", bbox: { x: 10, y: 20, width: 35, height: 10 }, confidence: 0.95 },
    { ...baseOcr, id: "ocr-b", cleanedText: "RG", bbox: { x: 50, y: 20, width: 18, height: 10 }, confidence: 0.94 },
    { ...baseOcr, id: "ocr-c", cleanedText: "251", bbox: { x: 74, y: 20, width: 28, height: 10 }, confidence: 0.93 }
  ], { page: { documentId: "doc-1", pageNumber: 1, imageWidth: 200, imageHeight: 100 } });

  const grouped = candidates.find((candidate) => candidate.cleanedText === "100.0.RG.251");
  assert.ok(grouped);
  assert.equal(grouped.candidateType, "ocr_grouped_tag");
  assert.equal(grouped.sourceKind, "grouped_ocr_line");
});

test("candidate generation adds visual symbol candidates when supported by nearby OCR", () => {
  const candidates = generateCandidates([
    { ...baseOcr, id: "ocr-pt", cleanedText: "PT101", bbox: { x: 92, y: 96, width: 34, height: 12 }, confidence: 0.96 }
  ], {
    page: { documentId: "doc-1", pageNumber: 1, imageWidth: 300, imageHeight: 200 },
    symbolDetections: [
      { type: "instrument_circle", documentId: "doc-1", pageNumber: 1, bbox: { x: 80, y: 80, width: 60, height: 60 }, confidence: 62 }
    ]
  });

  const symbol = candidates.find((candidate) => candidate.candidateType === "symbol_instrument_circle");
  assert.ok(symbol);
  assert.equal(symbol.sourceKind, "computer_vision_symbol");
  assert.match(symbol.nearbyText, /PT101/);
});
