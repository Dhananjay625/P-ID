// Re-run ONLY visual symbol detection over every already-processed document and persist the results
// into the symbol_detections table, without touching OCR, candidates, or the paid LLM validation.
//
// Why this exists: after swapping the symbol detector (classical CV -> pretrained YOLOv5), the stored
// documents still had no symbol rows, and a full re-process would needlessly re-run OCR and spend on
// OpenAI. This backfills just the detector output so the review UI's "Symbols (YOLO)" overlay lights
// up on existing documents. Safe to re-run: it replaces a document's symbol rows each time.
//
// Usage:  PYTHON=.venv-ocr/bin/python3 node scripts/backfillSymbols.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, getPages, replaceDocumentSymbols, insertSymbolDetection } from "../server/lib/storage.js";
import { detectPageSymbols } from "../server/lib/symbolDetection.js";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = getDb(appRoot);

// The DB stores ABSOLUTE image paths captured at processing time. If the repo was later moved/renamed
// (it was: "P&ID AI 2" -> "PID_AI_2"), those paths are stale. The render PNGs still live under the
// current appRoot at data/renders/<docId>/pages/page-<n>.png, so fall back to that when the stored
// path is gone rather than skipping the page.
function resolveImagePath(docId, page) {
  if (page.imagePath && fs.existsSync(page.imagePath)) return page.imagePath;
  const rebuilt = path.resolve(appRoot, "data", "renders", docId, "pages", `page-${page.pageNumber}.png`);
  return fs.existsSync(rebuilt) ? rebuilt : page.imagePath;
}

const documents = db.prepare("SELECT id, name FROM documents ORDER BY created_at").all();
if (documents.length === 0) {
  console.log("No documents in the database — nothing to backfill.");
  process.exit(0);
}

console.log(`Backfilling symbols for ${documents.length} document(s) with the ${process.env.SYMBOL_DETECTOR === "classical" ? "classical" : "YOLO"} detector.\n`);

let grandTotal = 0;
for (const doc of documents) {
  const pages = getPages(db, doc.id);
  replaceDocumentSymbols(db, doc.id);
  let docTotal = 0;
  for (const page of pages) {
    try {
      const symbols = await detectPageSymbols({ appRoot, page: { ...page, imagePath: resolveImagePath(doc.id, page) } });
      symbols.forEach((symbol) => insertSymbolDetection(db, {
        ...symbol,
        documentId: symbol.documentId || doc.id,
        pageNumber: symbol.pageNumber || page.pageNumber
      }));
      docTotal += symbols.length;
    } catch (error) {
      console.error(`  ! ${doc.id} page ${page.pageNumber}: ${error.message}`);
    }
  }
  grandTotal += docTotal;
  console.log(`  ${doc.id} (${doc.name || "unnamed"}): ${docTotal} symbol(s) across ${pages.length} page(s)`);
}

console.log(`\nDone. ${grandTotal} symbol(s) persisted across ${documents.length} document(s).`);
