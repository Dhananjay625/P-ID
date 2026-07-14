// Re-scores an existing precisionHarness JSONL offline — no API calls, free to re-run.
//
// Exists because the harness captures every register row (`--tags`), so SCORING can be revised
// without re-spending the LLM budget that produced the rows. That mattered here: the duplicate
// definition changed mid-analysis, and re-running 20 doc-runs purely to re-score them would have
// been waste.
//
// Reports precision under BOTH duplicate definitions, because neither is honest alone:
//
//   GEOMETRIC — the pipeline's own predicate. Yields ~0 duplicates BY CONSTRUCTION, because the
//               register has already passed through mergeDuplicateDetections, which enforces
//               exactly that predicate. It is an OPTIMISTIC bound: it can confirm the merge is
//               self-consistent and nothing more. A metric that cannot fail is not a metric.
//   TEXTUAL   — any repeated `tag|category`, no geometry. This is the definition behind the
//               55%→85% baseline, so it is the only number comparable to it. It is a PESSIMISTIC
//               bound: it counts a line label legitimately repeated along a pipe run as a false
//               positive, which the pipeline deliberately refuses to merge.
//
// True precision lies between the two and cannot be pinned down without the manual ground-truth
// labels being produced separately. NEITHER number is ground truth.
//
// Usage: node scripts/scoreRuns.mjs <path-to-harness.jsonl>
import fs from "node:fs";
import { isAllowedTag } from "../server/lib/validation.js";

const TAGLESS = new Set(["annotation", "title_block"]);
const DOC_ORDER = ["01062", "01063", "01064", "01065", "01066", "01067", "0446", "G60"];

const jsonlPath = process.argv[2];
const records = fs.readFileSync(jsonlPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));

// A row is a false positive if it has no tag, its tag is malformed, or it repeats a row already
// counted. `dupTextual` uses the tag-only key — see the header for why both bounds are reported.
function score(rows) {
  const seen = new Set();
  let tp = 0;
  let empty = 0;
  let malformed = 0;
  let dupTextual = 0;
  for (const row of rows) {
    const tag = String(row.tag || "").trim();
    const category = String(row.category || "unknown");
    if (!tag) { empty += 1; continue; }
    const key = `${tag.toLowerCase()}|${category.toLowerCase()}`;
    if (seen.has(key)) { dupTextual += 1; continue; }
    seen.add(key);
    if (!TAGLESS.has(category) && !isAllowedTag(tag)) { malformed += 1; continue; }
    tp += 1;
  }
  return { total: rows.length, tp, empty, malformed, dupTextual, fp: empty + malformed + dupTextual };
}

const byDoc = new Map();
for (const record of records) {
  if (!byDoc.has(record.label)) byDoc.set(record.label, []);
  byDoc.get(record.label).push(record);
}

const range = (values) => (Math.min(...values) === Math.max(...values) ? `${values[0]}` : `${Math.min(...values)}-${Math.max(...values)}`);

let pooledRows = 0;
let pooledTpTextual = 0;
let pooledTpGeom = 0;

console.log(`${"Doc".padEnd(7)}${"Runs".padEnd(6)}${"Rows".padEnd(10)}${"TP".padEnd(10)}${"FP".padEnd(9)}${"P(text)".padEnd(9)}${"P(geom)".padEnd(9)}FP breakdown`);
for (const doc of DOC_ORDER) {
  const all = byDoc.get(doc) || [];
  const ok = all.filter((record) => !record.error);
  const errors = all.filter((record) => record.error);
  if (!ok.length) {
    console.log(`${doc.padEnd(7)}0     — all ${all.length} run(s) failed: ${errors[0]?.error}`);
    continue;
  }
  const scored = ok.map((record) => score(record.rows || []));
  const rows = scored.map((s) => s.total);
  const tps = scored.map((s) => s.tp);
  const fps = scored.map((s) => s.fp);
  // Geometric TP = every non-empty, well-formed row: the merge already removed geometric dups,
  // so the textual duplicates it spared are counted as true positives under this bound.
  const tpGeom = scored.map((s) => s.tp + s.dupTextual);

  const totalRows = rows.reduce((a, b) => a + b, 0);
  const totalTp = tps.reduce((a, b) => a + b, 0);
  const totalTpGeom = tpGeom.reduce((a, b) => a + b, 0);
  pooledRows += totalRows;
  pooledTpTextual += totalTp;
  pooledTpGeom += totalTpGeom;

  const pct = (n) => `${Math.round((n / totalRows) * 100)}%`;
  const sum = (key) => scored.reduce((acc, s) => acc + s[key], 0);
  console.log(
    `${doc.padEnd(7)}${String(ok.length).padEnd(6)}${range(rows).padEnd(10)}${range(tps).padEnd(10)}${range(fps).padEnd(9)}` +
    `${pct(totalTp).padEnd(9)}${pct(totalTpGeom).padEnd(9)}` +
    `empty ${sum("empty")}, malformed ${sum("malformed")}, dup ${sum("dupTextual")}` +
    (errors.length ? `  [${errors.length} run(s) FAILED]` : "")
  );
}
console.log();
console.log(`POOLED over ${pooledRows} register rows:`);
console.log(`  precision (textual, comparable to the 55%->85% baseline): ${Math.round((pooledTpTextual / pooledRows) * 100)}%`);
console.log(`  precision (geometric, optimistic bound):                  ${Math.round((pooledTpGeom / pooledRows) * 100)}%`);
console.log();
console.log("NEITHER number is ground truth. Manual labels do not exist yet.");
