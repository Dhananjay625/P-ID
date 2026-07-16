import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mapReviewItemToLegacyRow, resolveDocumentFullPath } from "../server/lib/pipeline.js";

const page = { imageWidth: 1000, imageHeight: 500 };

test("mapReviewItemToLegacyRow derives register source type/subtype from the TAG, not the category", () => {
  // The register's coded vocabulary comes from the tag's function code — category is irrelevant here.
  const row = mapReviewItemToLegacyRow({ id: "val-1", category: "instrument", tag: "360.1.PIT.012", confidence: 90 }, page);
  assert.equal(row.sourceType, "Vi");
  assert.equal(row.sourceSubtype, "Transmitter, pressure indicator");
});

test("mapReviewItemToLegacyRow leaves source type/subtype BLANK for a code-less or missing tag", () => {
  // A numeric flange tag has no function code; we do not guess a classification.
  const numeric = mapReviewItemToLegacyRow({ id: "val-2", category: "equipment", tag: "360.1.209" }, page);
  assert.equal(numeric.sourceType, "");
  assert.equal(numeric.sourceSubtype, "");
  const untagged = mapReviewItemToLegacyRow({ id: "val-3" }, page);
  assert.equal(untagged.sourceType, "");
  assert.equal(untagged.sourceSubtype, "");
});

test("mapReviewItemToLegacyRow buckets confidence into High/Medium/Low bands", () => {
  assert.equal(mapReviewItemToLegacyRow({ id: "a", confidence: 90 }, page).confidenceBand, "High");
  assert.equal(mapReviewItemToLegacyRow({ id: "b", confidence: 70 }, page).confidenceBand, "Medium");
  assert.equal(mapReviewItemToLegacyRow({ id: "c", confidence: 40 }, page).confidenceBand, "Low");
});

test("mapReviewItemToLegacyRow converts pixel bbox into a percent-of-page bounding box", () => {
  const row = mapReviewItemToLegacyRow({
    id: "val-4",
    confidence: 90,
    bbox: { x: 100, y: 50, width: 200, height: 100 }
  }, page);
  assert.deepEqual(row.boundingBox, { x: 10, y: 10, width: 20, height: 20 });
  assert.deepEqual(row.pagePixelBox, { x: 100, y: 50, width: 200, height: 100 });
});

test("mapReviewItemToLegacyRow returns a null boundingBox when no page is available", () => {
  const row = mapReviewItemToLegacyRow({
    id: "val-5",
    confidence: 90,
    bbox: { x: 100, y: 50, width: 200, height: 100 }
  }, null);
  assert.equal(row.boundingBox, null);
});

test("mapReviewItemToLegacyRow marks validated rows and surfaces the rejection reason as uncertainty", () => {
  const row = mapReviewItemToLegacyRow({
    id: "val-6",
    confidence: 90,
    rejectedReason: "low_confidence"
  }, page);
  assert.equal(row.boundingBoxSource, "validated");
  assert.equal(row.uncertaintyReason, "low_confidence");
});

test("mapReviewItemToLegacyRow explains needs_attention rows with no rejection reason", () => {
  const row = mapReviewItemToLegacyRow({
    id: "val-7",
    confidence: 90,
    reviewStatus: "needs_attention"
  }, page);
  assert.equal(row.boundingBoxSource, "ocr");
  assert.equal(row.uncertaintyReason, "Needs reviewer validation.");
  assert.equal(row.validationStatus, "needs_attention");
});

test("mapReviewItemToLegacyRow defaults validationStatus to pending_review when unset", () => {
  const row = mapReviewItemToLegacyRow({ id: "val-8", confidence: 90 }, page);
  assert.equal(row.validationStatus, "pending_review");
  assert.equal(row.uncertaintyReason, "");
});

test("mapReviewItemToLegacyRow passes through real methane assessment from the LLM instead of hardcoding Unclear", () => {
  const row = mapReviewItemToLegacyRow({
    id: "val-9",
    confidence: 90,
    methaneRelevance: "Likely methane",
    methaneReasoning: "Service code FG (fuel gas) visible in nearby text."
  }, page);
  assert.equal(row.methaneRelevance, "Likely methane");
  assert.equal(row.methaneReasoning, "Service code FG (fuel gas) visible in nearby text.");
});

test("mapReviewItemToLegacyRow falls back to Unclear/empty when the LLM supplied no methane assessment", () => {
  const row = mapReviewItemToLegacyRow({ id: "val-10", confidence: 90 }, page);
  assert.equal(row.methaneRelevance, "Unclear");
  assert.equal(row.methaneReasoning, "");
});

test("resolveDocumentFullPath resolves a document's path relative to the sample directory", () => {
  const sampleDir = "/library/root";
  const result = resolveDocumentFullPath("/app", sampleDir, { path: "P&ID Files/drawing.pdf", name: "drawing.pdf" });
  assert.equal(result, path.resolve(sampleDir, "P&ID Files/drawing.pdf"));
});

test("resolveDocumentFullPath falls back to the document name when path is missing", () => {
  const sampleDir = "/library/root";
  const result = resolveDocumentFullPath("/app", sampleDir, { name: "drawing.pdf" });
  assert.equal(result, path.resolve(sampleDir, "drawing.pdf"));
});
