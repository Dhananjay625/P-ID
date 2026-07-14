import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  getDocument,
  getDocumentByPath,
  getOverlays,
  getPage,
  getPages,
  insertOcrResult,
  insertPage,
  insertValidatedExtraction,
  makeId,
  migrate,
  replaceDocumentProcessingData,
  updateReviewStatus,
  upsertDocument
} from "../server/lib/storage.js";

function freshDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

test("migrate creates all expected tables", () => {
  const db = freshDb();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  for (const expected of [
    "documents",
    "document_pages",
    "document_tiles",
    "ocr_results",
    "extraction_candidates",
    "ai_extraction_results",
    "validated_extractions",
    "review_actions",
    "processing_logs"
  ]) {
    assert.ok(tables.includes(expected), `expected table ${expected} to exist`);
  }
});

test("migrate is idempotent and safe to run twice", () => {
  const db = freshDb();
  assert.doesNotThrow(() => migrate(db));
});

test("upsertDocument creates a new document row", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "P&ID Files/drawing.pdf", mimeType: "application/pdf", size: 1024 });
  assert.equal(doc.name, "drawing.pdf");
  assert.equal(doc.path, "P&ID Files/drawing.pdf");
  assert.equal(doc.status, "uploaded");
  assert.equal(getDocument(db, doc.id).id, doc.id);
  assert.equal(getDocumentByPath(db, "P&ID Files/drawing.pdf").id, doc.id);
});

test("upsertDocument updates the existing row instead of duplicating on the same path", () => {
  const db = freshDb();
  const first = upsertDocument(db, { name: "drawing.pdf", path: "P&ID Files/drawing.pdf", status: "uploaded" });
  const second = upsertDocument(db, { name: "drawing-renamed.pdf", path: "P&ID Files/drawing.pdf", status: "processed" });
  assert.equal(second.id, first.id);
  assert.equal(second.name, "drawing-renamed.pdf");
  assert.equal(second.status, "processed");
  const count = db.prepare("SELECT COUNT(*) AS n FROM documents").get().n;
  assert.equal(count, 1);
});

test("insertPage and getPage/getPages round-trip page metadata", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "drawing.pdf" });
  insertPage(db, {
    id: "page-1",
    documentId: doc.id,
    pageNumber: 1,
    pdfWidth: 612,
    pdfHeight: 792,
    imageWidth: 2000,
    imageHeight: 2600,
    dpi: 300,
    renderScaleX: 3.27,
    renderScaleY: 3.27,
    rotation: 0,
    imagePath: "data/pages/page-1.png"
  });
  const page = getPage(db, doc.id, 1);
  assert.equal(page.imageWidth, 2000);
  assert.equal(page.dpi, 300);
  assert.equal(getPages(db, doc.id).length, 1);
});

test("insertOcrResult stores a JSON-serialized bbox that getOverlays parses back into an object", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "drawing.pdf" });
  insertPage(db, {
    id: "page-1", documentId: doc.id, pageNumber: 1, pdfWidth: 612, pdfHeight: 792,
    imageWidth: 2000, imageHeight: 2600, dpi: 300, renderScaleX: 1, renderScaleY: 1, rotation: 0, imagePath: "x.png"
  });
  insertOcrResult(db, {
    id: "ocr-1",
    documentId: doc.id,
    pageNumber: 1,
    sourceTileId: "tile-1",
    rawText: "PI-101",
    cleanedText: "PI101",
    bbox: { x: 10, y: 20, width: 30, height: 40 },
    confidence: 0.92,
    provider: "paddleocr"
  });
  const overlays = getOverlays(db, doc.id, 1);
  assert.equal(overlays.ocr.length, 1);
  assert.deepEqual(overlays.ocr[0].bbox, { x: 10, y: 20, width: 30, height: 40 });
});

test("getOverlays parses sourceTileIds JSON for validated extractions", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "drawing.pdf" });
  insertPage(db, {
    id: "page-1", documentId: doc.id, pageNumber: 1, pdfWidth: 612, pdfHeight: 792,
    imageWidth: 2000, imageHeight: 2600, dpi: 300, renderScaleX: 1, renderScaleY: 1, rotation: 0, imagePath: "x.png"
  });
  insertValidatedExtraction(db, {
    id: "val-1",
    aiResultId: "ai-1",
    documentId: doc.id,
    pageNumber: 1,
    sourceTileIds: ["tile-1", "tile-2"],
    category: "instrument",
    tag: "PI101",
    description: "Pressure indicator",
    bbox: { x: 1, y: 2, width: 3, height: 4 },
    evidenceText: "PI101",
    confidence: 91,
    reviewStatus: "pending_review",
    rejectedReason: ""
  });
  const overlays = getOverlays(db, doc.id, 1);
  assert.equal(overlays.validated.length, 1);
  assert.deepEqual(overlays.validated[0].sourceTileIds, ["tile-1", "tile-2"]);
});

test("updateReviewStatus updates the row and records a review action", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "drawing.pdf" });
  insertPage(db, {
    id: "page-1", documentId: doc.id, pageNumber: 1, pdfWidth: 612, pdfHeight: 792,
    imageWidth: 2000, imageHeight: 2600, dpi: 300, renderScaleX: 1, renderScaleY: 1, rotation: 0, imagePath: "x.png"
  });
  insertValidatedExtraction(db, {
    id: "val-1", aiResultId: "ai-1", documentId: doc.id, pageNumber: 1, sourceTileIds: [],
    category: "instrument", tag: "PI101", description: "", bbox: { x: 0, y: 0, width: 1, height: 1 },
    evidenceText: "", confidence: 80, reviewStatus: "pending_review", rejectedReason: ""
  });
  const updated = updateReviewStatus(db, "val-1", doc.id, { reviewStatus: "approved" });
  assert.equal(updated.review_status, "approved");
  const actions = db.prepare("SELECT * FROM review_actions WHERE extraction_id = ?").all("val-1");
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "approved");
});

test("updateReviewStatus returns null for an unknown extraction id", () => {
  const db = freshDb();
  assert.equal(updateReviewStatus(db, "does-not-exist", "doc-1", { reviewStatus: "approved" }), null);
});

test("replaceDocumentProcessingData clears derived rows but keeps the document", () => {
  const db = freshDb();
  const doc = upsertDocument(db, { name: "drawing.pdf", path: "drawing.pdf" });
  insertPage(db, {
    id: "page-1", documentId: doc.id, pageNumber: 1, pdfWidth: 612, pdfHeight: 792,
    imageWidth: 2000, imageHeight: 2600, dpi: 300, renderScaleX: 1, renderScaleY: 1, rotation: 0, imagePath: "x.png"
  });
  replaceDocumentProcessingData(db, doc.id);
  assert.equal(getPages(db, doc.id).length, 0);
  assert.ok(getDocument(db, doc.id), "document row itself should survive reprocessing cleanup");
});

test("makeId generates unique, prefixed identifiers", () => {
  const first = makeId("val");
  const second = makeId("val");
  assert.match(first, /^val-\d+-[a-z0-9]+$/);
  assert.notEqual(first, second);
});
