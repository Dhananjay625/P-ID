// Agreement-curve measurement for the multi-run review layer.
//
// Runs the real post-candidate pipeline K times on a document and records, per RUN,
// the set of candidateIds that produced a register-eligible row. Candidate generation
// is deterministic (verified: identical candidate counts across all 30 prior runs), so
// candidateId is a valid cross-run join key and the ONLY thing varying is the LLM call.
//
// Emits raw per-run observations to JSON; curve analysis is done separately so the
// expensive API calls are paid for exactly once.
//
// Usage: node --env-file=.env agreementCurve.mjs --doc 01064 --runs 8 --out <path>

import path from "node:path";
import fs from "node:fs";
import Database from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/node_modules/better-sqlite3/lib/index.js";
import { detectPageSymbols } from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/server/lib/symbolDetection.js";
import { generateCandidates } from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/server/lib/candidates.js";
import { validateCandidatesWithAI } from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/server/lib/openaiValidation.js";
import { validateExtractionResult } from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/server/lib/validation.js";
import { assembleValidatedRow } from "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq/server/lib/stages/rowAssembly.js";

const appRoot = "/Users/dhananjaymahendiratta/Developer/P&ID AI 2/extractiq";
const DOC_IDS = {
  "01062": "doc-1781362288644-qdvbvy05", "01063": "doc-1781362288641-6hpo9h7w",
  "01064": "doc-1781362288641-1w2mi7o7", "01065": "doc-1781362288642-3nzrs7li",
  "01066": "doc-1781362288642-ff0sscrw", "01067": "doc-1781362288643-zr1of4dt",
  "0446": "doc-1781362288643-etdtnpcg", "G60": "doc-1781362288644-em1pohi9"
};
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };

const label = arg("doc", "01064");
const K = Number(arg("runs", "8"));
const outPath = arg("out", "");
const docId = DOC_IDS[label];

const db = new Database(path.join(appRoot, "data/extractiq.sqlite"), { readonly: true });
const p = db.prepare("SELECT * FROM document_pages WHERE document_id=? ORDER BY page_number LIMIT 1").get(docId);
const page = { documentId: docId, pageNumber: p.page_number, imageWidth: p.image_width, imageHeight: p.image_height, imagePath: p.image_path };
const ocr = db.prepare("SELECT id, source_tile_id, raw_text, cleaned_text, bbox_json, confidence, page_number FROM ocr_results WHERE document_id=? AND page_number=?").all(docId, p.page_number)
  .map((o) => ({ id: o.id, documentId: docId, pageNumber: o.page_number, sourceTileId: o.source_tile_id, rawText: o.raw_text, cleanedText: o.cleaned_text, bbox: JSON.parse(o.bbox_json), confidence: o.confidence }));

// Deterministic prefix — computed ONCE, shared by every run (this is the whole premise).
const symbols = await detectPageSymbols({ appRoot, page: { ...page } }).catch(() => []);
const candidates = generateCandidates(ocr, { page, symbolDetections: symbols });
const knownIds = new Set(candidates.map((c) => c.id));
process.stderr.write(`[${label}] ${candidates.length} candidates (deterministic), ${symbols.length} symbols; ${K} runs\n`);

const isRegisterReviewItem = (row) =>
  row && !row.rejectedReason && ["pending_review", "approved", "corrected", "needs_attention"].includes(row.reviewStatus);

const model = process.env.OPENAI_MODEL || "gpt-5.4-mini";
const apiKey = process.env.OPENAI_API_KEY;

async function oneRun(runIndex) {
  const t0 = Date.now();
  const ai = await validateCandidatesWithAI({ candidates, page, provider: "openai", model, apiKey });
  if (ai.skipped) return { run: runIndex, error: `skipped: ${ai.reason}` };
  const rows = (ai.results || []).map((r, i) => assembleValidatedRow({
    aiResult: r, page,
    validation: validateExtractionResult(r, page, { ocrResults: ocr, blankMetrics: null }),
    documentId: docId,
    ids: { valId: `v-${i}`, aiResultId: `a-${i}`, candidateId: knownIds.has(r.id) ? r.id : undefined }
  })).filter(isRegisterReviewItem);

  const observed = rows
    .filter((r) => r.candidateId)
    .map((r) => ({ candidateId: r.candidateId, tag: String(r.tag || "").trim(), category: r.category, confidence: r.confidence }));
  return {
    run: runIndex, label,
    candidates: candidates.length,
    aiResults: (ai.results || []).length,
    registerRows: rows.length,
    untraceable: rows.filter((r) => !r.candidateId).length,
    elapsedMs: Date.now() - t0,
    observed
  };
}

// Runs are independent -> run them in parallel (this is also what the product does).
const wallStart = Date.now();
const results = await Promise.all(Array.from({ length: K }, (_, i) => oneRun(i + 1).catch((e) => ({ run: i + 1, error: e.message }))));
const wallMs = Date.now() - wallStart;

const ok = results.filter((r) => !r.error);
process.stderr.write(`[${label}] ${ok.length}/${K} ok; wall ${Math.round(wallMs / 1000)}s; sum-of-runs ${Math.round(ok.reduce((s, r) => s + r.elapsedMs, 0) / 1000)}s\n`);
const payload = { label, candidates: candidates.length, K, wallMs, runs: results };
if (outPath) fs.writeFileSync(outPath, JSON.stringify(payload, null, 1));
console.log(JSON.stringify({ label, K, ok: ok.length, wallMs, registerRows: ok.map((r) => r.registerRows), errors: results.filter((r) => r.error).map((r) => r.error) }));
