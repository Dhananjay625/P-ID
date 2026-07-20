// Live Path B precision harness.
//
// Drives the real post-render stages end-to-end for a set of documents and
// scores precision with the same false-positive definition used for the
// 2026-07-11 baseline (FP = empty-tag OR malformed-tag OR duplicate).
//
//   stored OCR (deterministic)  ->  live symbol detection (OpenCV)
//     ->  generateCandidates (with region suppression)
//     ->  validateCandidatesWithAI  [LIVE OpenAI, temperature 0]
//     ->  validateExtractionResult  ->  assembleValidatedRow
//     ->  mergeDuplicateDetections  ->  register filter  ->  classify
//
// Usage:
//   PYTHON=.venv-ocr/bin/python node --env-file=.env scripts/precisionHarness.mjs \
//     --docs 01067,01064,... --run run1 --out /tmp/run1.json
//
// OCR is deterministic (stored candidates == a fresh OCR run, established in the
// 2026-07-10/11 entries), so re-OCR is skipped; every other stage runs fresh.

import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { detectPageSymbols } from "../server/lib/symbolDetection.js";
import { generateCandidates } from "../server/lib/candidates.js";
import { validateCandidatesWithAI } from "../server/lib/openaiValidation.js";
import { validateExtractionResult, isAllowedTag } from "../server/lib/validation.js";
import { assembleValidatedRow } from "../server/lib/stages/rowAssembly.js";
import { isDuplicateDetection, mergeDuplicateDetections } from "../server/lib/duplicateMerge.js";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DOC_IDS = {
  // The ONLY document with a ground-truth register, and so the only one `scoreGroundTruth.mjs` can
  // score. It was absent from this map until 2026-07-17, which is why every historical P/R sweep ran
  // from uncommitted job scratch (`sweep_ro.sh`) and left nothing reproducible behind.
  "DOC-EXAMPLE": "doc-1784027324373-w7og0evs",
  "01062": "doc-1781362288644-qdvbvy05",
  "01063": "doc-1781362288641-6hpo9h7w",
  "01064": "doc-1781362288641-1w2mi7o7",
  "01065": "doc-1781362288642-3nzrs7li",
  "01066": "doc-1781362288642-ff0sscrw",
  "01067": "doc-1781362288643-zr1of4dt",
  "0446": "doc-1781362288643-etdtnpcg",
  "G60": "doc-1781362288644-em1pohi9"
};

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// The OpenAI Responses call in openaiValidation.js has no request timeout, so a
// stalled call hangs the whole sweep (this is what killed the first attempt).
// Wrap it here so a slow doc is recorded as an error and the sweep continues.
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout ${label} after ${ms}ms`)), ms))
  ]);
}
const LLM_TIMEOUT_MS = Number(process.env.HARNESS_LLM_TIMEOUT_MS || 240000);

const runLabel = arg("run", "run");
const docLabels = arg("docs", Object.keys(DOC_IDS).join(",")).split(",").map((s) => s.trim()).filter(Boolean);

const db = new Database(path.resolve(appRoot, "data/extractiq.sqlite"), { readonly: true });
const model = process.env.OPENAI_MODEL || "gpt-5.4-mini";
const apiKey = process.env.OPENAI_API_KEY || "";

function loadPage(docId) {
  const p = db.prepare("SELECT * FROM document_pages WHERE document_id=? ORDER BY page_number LIMIT 1").get(docId);
  if (!p) return null;
  return { documentId: docId, pageNumber: p.page_number, imageWidth: p.image_width, imageHeight: p.image_height, imagePath: p.image_path };
}

function loadOcr(docId, pageNumber) {
  return db.prepare("SELECT id, source_tile_id, raw_text, cleaned_text, bbox_json, confidence, page_number FROM ocr_results WHERE document_id=? AND page_number=?").all(docId, pageNumber)
    .map((o) => ({ id: o.id, documentId: docId, pageNumber: o.page_number, sourceTileId: o.source_tile_id, rawText: o.raw_text, cleanedText: o.cleaned_text, bbox: JSON.parse(o.bbox_json), confidence: o.confidence }));
}

function isRegisterReviewItem(row) {
  if (!row) return false;
  if (row.rejectedReason) return false;
  return ["pending_review", "approved", "corrected", "needs_attention"].includes(row.reviewStatus);
}

// FP definition: empty tag, malformed tag, or duplicate.
//
// "Duplicate" is decided by isDuplicateDetection — the SAME predicate the pipeline's duplicate
// merge uses — not by a private textual rule. It previously counted ANY repeated `tag|category`
// on a page as a duplicate FP, with zero geometry, while the merge code required spatial
// overlap. The two disagreed, and the damage ran both ways:
//   - It penalised rows the code deliberately keeps: a line label legitimately repeated along a
//     pipe run (disjoint boxes) scored as a false positive. Precision was understated.
//   - It MASKED a real merge bug. Because it flagged same-tag rows regardless of geometry, it
//     could not tell that the containment floor was set too high to fire on any actual
//     duplicate pair. It reported "duplicates are 83% of FPs" while being structurally
//     incapable of showing why.
// Importing the predicate makes drift impossible: one definition, one source of truth.
// (DEBUG_MAP row 4.)
// TWO duplicate definitions are reported, deliberately, because neither alone is honest and the
// truth lies between them. Ground truth does not exist yet, so this is a PROXY either way.
//
//   dupGeom    — the pipeline's OWN predicate (isDuplicateDetection). This is ~0 BY
//                CONSTRUCTION: the register has already passed through mergeDuplicateDetections,
//                which enforces exactly this predicate, so re-testing it can only confirm the
//                merge is self-consistent. It CANNOT show that duplicates are gone. Scoring
//                precision on this alone yields a beautiful 1.000 that means nothing — the exact
//                mirror of the old bug, which fired on every repeated tag and so always found
//                duplicates. A metric that cannot fail is not a metric.
//
//   dupTextual — the ORIGINAL baseline definition: any repeated `tag|category` on a page, no
//                geometry. It OVERCOUNTS, because it penalises a line label legitimately repeated
//                along a pipe run (which the code correctly refuses to merge). But it is the
//                definition behind the 55%→85% baseline, so it is the only number comparable to
//                it — and the only one that can still catch a duplicate the merge predicate is
//                itself blind to.
//
// Both are reported. `precision` is the geometry-consistent (optimistic) bound; `precisionTextual`
// is the pessimistic bound comparable to the baseline. Real precision lies between them and cannot
// be pinned down without the manual labels being produced separately.
function classify(rows) {
  const kept = [];
  const seenTextual = new Set();
  let tp = 0, empty = 0, malformed = 0, dupGeom = 0, dupTextual = 0;
  for (const r of rows) {
    const tag = String(r.tag || "").trim();
    const cat = String(r.category || "unknown");
    if (!tag) { empty++; continue; }

    const textualKey = `${tag.toLowerCase()}|${cat.toLowerCase()}`;
    if (seenTextual.has(textualKey)) dupTextual++;
    seenTextual.add(textualKey);

    if (kept.some((k) => isDuplicateDetection(k, r))) { dupGeom++; continue; }
    kept.push(r);
    const tagBearing = !["annotation", "title_block"].includes(cat);
    if (tagBearing && !isAllowedTag(tag)) { malformed++; continue; }
    tp++;
  }
  const total = rows.length;
  const fp = empty + malformed + dupGeom;
  // Under the textual definition, every repeated tag beyond the first is an FP, including the
  // ones the geometric definition (correctly or not) spares.
  const tpTextual = Math.max(0, tp - Math.max(0, dupTextual - dupGeom));
  return {
    total,
    tp,
    fp,
    empty,
    malformed,
    dup: dupGeom,
    dupTextual,
    precision: total ? +(tp / total).toFixed(3) : null,
    precisionTextual: total ? +(tpTextual / total).toFixed(3) : null
  };
}

async function runDoc(label) {
  const docId = DOC_IDS[label];
  const page = loadPage(docId);
  if (!page) return { label, error: "no page" };
  const ocr = loadOcr(docId, page.pageNumber);
  let symbols = [];
  try {
    symbols = await detectPageSymbols({ appRoot, page: { ...page } });
  } catch (e) {
    symbols = [];
  }
  const candidates = generateCandidates(ocr, { page, symbolDetections: symbols });
  let ai;
  try {
    ai = await withTimeout(validateCandidatesWithAI({ candidates, page, provider: "openai", model, apiKey }), LLM_TIMEOUT_MS, label);
  } catch (e) {
    return { label, error: `llm: ${e.message}`, candidates: candidates.length, symbols: symbols.length };
  }
  if (ai.skipped) return { label, error: `skipped: ${ai.reason}`, candidates: candidates.length };

  const validated = (ai.results || []).map((r, i) => assembleValidatedRow({
    aiResult: r, page,
    validation: validateExtractionResult(r, page, { ocrResults: ocr, blankMetrics: null }),
    documentId: docId, ids: { valId: `v-${i}`, aiResultId: `a-${i}` }
  }));
  const register = mergeDuplicateDetections(validated).filter(isRegisterReviewItem);
  const score = classify(register);
  const rec = {
    label, symbols: symbols.length, candidates: candidates.length, aiResults: (ai.results || []).length,
    registerRows: register.length, ...score
  };
  // --tags: emit the actual register tags so the "TP" proxy (well-formed + unique)
  // can be audited against real drawing content rather than trusted blindly.
  if (process.argv.includes("--tags")) {
    rec.rows = register.map((r) => ({ tag: String(r.tag || ""), category: String(r.category || "unknown"), confidence: r.confidence }));
  }
  return rec;
}

const fs = await import("node:fs");
const runs = Number(arg("runs", "1"));
const jsonlPath = arg("jsonl", "");
const outPath = arg("out", "");

const all = [];
for (let run = 1; run <= runs; run += 1) {
  const label = runs > 1 ? `${runLabel}${run}` : runLabel;
  for (const doc of docLabels) {
    process.stderr.write(`[${label}] ${doc} ...\n`);
    const rec = { run: label, ...(await runDoc(doc)) };
    all.push(rec);
    // Persist incrementally so a crash/reap keeps every completed doc.
    if (jsonlPath) fs.appendFileSync(jsonlPath, JSON.stringify(rec) + "\n");
  }
}

// Per-run summaries from the accumulated records.
const byRun = {};
for (const r of all) (byRun[r.run] = byRun[r.run] || []).push(r);
const summary = { runs: Object.entries(byRun).map(([run, recs]) => {
  const agg = recs.filter((r) => !r.error);
  const tp = agg.reduce((s, r) => s + (r.tp || 0), 0);
  const rows = agg.reduce((s, r) => s + (r.total || 0), 0);
  return { run, totalRows: rows, totalTP: tp, totalFP: rows - tp, precision: rows ? +(tp / rows).toFixed(3) : null, perDoc: recs };
}) };
console.log(JSON.stringify(summary, null, 2));
if (outPath) fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
