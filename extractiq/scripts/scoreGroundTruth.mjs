// Ground-truth precision/recall scorer.
//
// WHY THIS EXISTS. Every recall number this project has ever quoted (R 0.430, the 0.651 OCR
// ceiling, the balloon regression) was produced by an agent hand-scoring register rows against
// the manager's spreadsheet inside a session, and then evaporated with that session. The numbers
// survived only as CHANGELOG prose. `scoreRuns.mjs` cannot replace this: it scores a PROXY
// (well-formed + unique tag) and says so in its own footer — it computes no recall at all.
// The consequence was that no plan's gate ("recall >= 0.55") could actually be fired. This script
// makes the number computable, repeatable, and reviewable.
//
// WHY IT CAN BE COMMITTED. The register is confidential client material and is gitignored
// (`*.xlsx`, blanket rule). CODE IS NOT CLIENT DATA. Only the spreadsheet is. So the scorer lives
// in the repo and reads the register from a path supplied at runtime (GROUND_TRUTH_XLSX). Nothing
// client-derived is hardcoded here — the tags, counts and denominators are all read at run time.
//
// THE ANSWER-KEY BOUNDARY — the most important rule in this file.
//
//   This script may read the answer key. NOTHING IN `server/` MAY EVER IMPORT IT.
//
// `tagRepair.js` carries the mirror of this rule ("a repair is accepted ONLY because the result
// matches the plant tag GRAMMAR, NEVER because it matches a known tag"). If the register ever
// reaches the pipeline, every number computed here becomes the answer key scoring itself. This
// file therefore imports nothing from `server/lib` and is imported by nothing.
//
// RULE 2, ENFORCED IN CODE RATHER THAN IN DISCIPLINE. The /86-vs-/103 denominator confusion
// invalidated an entire plan. Discipline did not prevent it. So every rate this script prints
// carries its own denominator inline and is physically incapable of being quoted bare.
//
// THE DENOMINATORS ARE NOT INTERCHANGEABLE — read this before quoting any number:
//
//   103  total register rows.
//    16  rows with Tag = N/A (13 flange + 3 monoflange). Unmatchable by tag BY CONSTRUCTION.
//    87  rows carrying a tag.
//    86  DISTINCT tags among those 87 — one tag (`360.1.RB.467`) is on two physically distinct
//        rows. Tag-based matching cannot tell those two apart, so 86 is the true tag-recall
//        denominator and 87 is the row count. This script reports both and derives neither from
//        the other by assumption. (`tagRepair.js` quotes grammar coverage as "68/87" — a THIRD
//        denominator. That is not an error there; it is why bare numbers are banned here.)
//
// Usage:
//   GROUND_TRUTH_XLSX="/path/to/register.xlsx" node scripts/scoreGroundTruth.mjs <harness.jsonl> [--doc DOC-EXAMPLE]
//   GROUND_TRUTH_XLSX="/path/to/register.xlsx" node scripts/scoreGroundTruth.mjs --self-test
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { unzipSync, strFromU8 } from "fflate";

const TAG_COLUMN = "I"; // "Tag" — verified against the sheet header row, not assumed.
const NA_PATTERN = /^n\/?\s*a$/i;

/** Normalizes a tag for comparison. Case and surrounding space only — never shape. Normalizing
 *  harder (stripping dots, padding serials) would manufacture matches and inflate recall. */
const normalizeTag = (value) => String(value ?? "").trim().toUpperCase();

const isNaTag = (value) => {
  const text = String(value ?? "").trim();
  return text === "" || NA_PATTERN.test(text);
};

/** Reads column `column` from the first worksheet of an xlsx, skipping the header row.
 *  Minimal by design: xlsx is a zip of XML and `fflate` is already a dependency, so this avoids
 *  adding a parser dependency for one column of one sheet. */
function readColumn(xlsxPath, column) {
  if (!fs.existsSync(xlsxPath)) {
    throw new Error(
      `Ground-truth register not found at "${xlsxPath}".\n` +
      `Set GROUND_TRUTH_XLSX to the register's path. The file is confidential client material and ` +
      `is deliberately NOT in this repo — see .gitignore.`
    );
  }
  const zip = unzipSync(new Uint8Array(fs.readFileSync(xlsxPath)));
  const sharedXml = zip["xl/sharedStrings.xml"] ? strFromU8(zip["xl/sharedStrings.xml"]) : "";
  const shared = [...sharedXml.matchAll(/<si>(.*?)<\/si>/gs)]
    .map((entry) => [...entry[1].matchAll(/<t[^>]*>(.*?)<\/t>/gs)].map((t) => t[1]).join(""));

  const sheetName = Object.keys(zip).find((name) => name.startsWith("xl/worksheets/sheet"));
  if (!sheetName) throw new Error(`No worksheet found inside "${xlsxPath}".`);
  const sheetXml = strFromU8(zip[sheetName]);

  const cellPattern = new RegExp(`<c r="${column}\\d+"(?:[^>]*?t="([^"]*)")?[^>]*>(?:<v>(.*?)</v>)?</c>`, "s");
  const values = [];
  for (const [, rowNumber, body] of sheetXml.matchAll(/<row[^>]*r="(\d+)"[^>]*>(.*?)<\/row>/gs)) {
    if (rowNumber === "1") continue; // header
    const cell = body.match(cellPattern);
    if (!cell) { values.push(""); continue; }
    const raw = cell[2] ?? "";
    values.push(cell[1] === "s" ? (shared[Number(raw)] ?? "") : raw);
  }
  return values;
}

/** @returns {{totalRows:number, naRows:number, taggedRows:number, uniqueTags:Set<string>, duplicatedTags:string[]}} */
export function loadGroundTruth(xlsxPath) {
  const column = readColumn(xlsxPath, TAG_COLUMN);
  const tagged = column.filter((value) => !isNaTag(value)).map(normalizeTag);
  const uniqueTags = new Set(tagged);
  const seen = new Set();
  const duplicatedTags = [];
  for (const tag of tagged) {
    if (seen.has(tag) && !duplicatedTags.includes(tag)) duplicatedTags.push(tag);
    seen.add(tag);
  }
  return {
    totalRows: column.length,
    naRows: column.length - tagged.length,
    taggedRows: tagged.length,
    uniqueTags,
    duplicatedTags
  };
}

/**
 * Scores one run's register rows against the ground truth.
 *
 * A row is a TRUE POSITIVE if its tag matches a distinct, not-yet-claimed ground-truth tag.
 * Everything else is a FALSE POSITIVE, in one of three named buckets, because "precision is low"
 * is not an actionable finding but "38 of 51 FPs are untagged rows" is:
 *   untagged  — no tag emitted at all. (The 16 Tag=N/A GT rows live here too: a correct
 *               "flange present, tag unknowable" row is INDISTINGUISHABLE from a junk empty row
 *               under tag-only scoring. This bucket is where that ambiguity is quarantined,
 *               and it is why "emit N/A rows" needs a provenance column before it is scored.)
 *   duplicate — a tag already claimed by an earlier row this run.
 *   unmatched — a tag that is not in the register at all.
 */
export function scoreRows(rows, groundTruth) {
  const claimed = new Set();
  const buckets = { untagged: 0, duplicate: 0, unmatched: 0 };
  const unmatchedTags = [];

  for (const row of rows) {
    // `isNaTag` is applied to BOTH sides on purpose. A literal "N/A" emitted by the pipeline means
    // the same thing as "N/A" in the register — no tag — so it must land in the same bucket. Judging
    // the two sides by different rules would file a correct "flange present, tag unknowable" row
    // under `unmatched` (a wrong tag) instead of `untagged` (no tag), which is exactly the
    // distinction the Tag=N/A decision turns on.
    if (isNaTag(row?.tag)) { buckets.untagged += 1; continue; }
    const tag = normalizeTag(row?.tag);
    if (!groundTruth.uniqueTags.has(tag)) { buckets.unmatched += 1; unmatchedTags.push(tag); continue; }
    if (claimed.has(tag)) { buckets.duplicate += 1; continue; }
    claimed.add(tag);
  }

  const tp = claimed.size;
  const fp = buckets.untagged + buckets.duplicate + buckets.unmatched;
  const recallDenominator = groundTruth.uniqueTags.size;
  const precisionDenominator = rows.length;
  const precision = precisionDenominator ? tp / precisionDenominator : 0;
  const recall = recallDenominator ? tp / recallDenominator : 0;

  return {
    tp,
    fp,
    fn: recallDenominator - tp,
    rows: precisionDenominator,
    precision,
    recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    precisionDenominator,
    recallDenominator,
    buckets,
    missedTags: [...groundTruth.uniqueTags].filter((tag) => !claimed.has(tag)),
    unmatchedTags
  };
}

/** Rule 2 made mechanical: a rate cannot be rendered without the denominator that produced it. */
const rate = (value, numerator, denominator) => `${value.toFixed(3)} (${numerator}/${denominator})`;

function reportRun(label, score) {
  console.log(
    `  ${label.padEnd(10)} ` +
    `P ${rate(score.precision, score.tp, score.precisionDenominator).padEnd(18)} ` +
    `R ${rate(score.recall, score.tp, score.recallDenominator).padEnd(16)} ` +
    `F1 ${score.f1.toFixed(3)}   ` +
    `FP: untagged ${score.buckets.untagged}, dup ${score.buckets.duplicate}, unmatched ${score.buckets.unmatched}`
  );
}

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const spread = (values) => Math.max(...values) - Math.min(...values);

// ── Self-test ────────────────────────────────────────────────────────────────
// A scorer nobody has tried to break is not evidence. These checks pin the scorer's own behaviour
// so a future reader can trust its numbers without re-deriving them, and they reproduce the
// validation recorded for the (now-lost) original scorer in CHANGELOG 2026-07-15
// ("self 1.000/1.000; drop-10 R=0.884; inject-10 P=0.896") — which is also how this rebuild was
// confirmed faithful to the one that produced the historical numbers.
function selfTest(groundTruth) {
  const perfect = [...groundTruth.uniqueTags].map((tag) => ({ tag, category: "unknown" }));
  const n = groundTruth.uniqueTags.size;
  const checks = [];

  const self = scoreRows(perfect, groundTruth);
  checks.push(["self (every GT tag, once)", self.precision === 1 && self.recall === 1,
    `P ${self.precision.toFixed(3)} R ${self.recall.toFixed(3)} — expected 1.000/1.000`]);

  const dropped = scoreRows(perfect.slice(0, n - 10), groundTruth);
  checks.push([`drop-10 (${n - 10} of ${n} tags)`, Math.abs(dropped.recall - (n - 10) / n) < 1e-9,
    `R ${rate(dropped.recall, dropped.tp, dropped.recallDenominator)} — expected ${((n - 10) / n).toFixed(3)}`]);

  const injected = scoreRows(
    [...perfect, ...Array.from({ length: 10 }, (_, i) => ({ tag: `999.9.ZZ.${String(i).padStart(3, "0")}` }))],
    groundTruth
  );
  checks.push([`inject-10 (${n} true + 10 false)`, Math.abs(injected.precision - n / (n + 10)) < 1e-9,
    `P ${rate(injected.precision, injected.tp, injected.precisionDenominator)} — expected ${(n / (n + 10)).toFixed(3)}`]);

  const duplicated = scoreRows([...perfect, perfect[0]], groundTruth);
  checks.push(["duplicate row is an FP, not a 2nd TP", duplicated.tp === n && duplicated.buckets.duplicate === 1,
    `TP ${duplicated.tp} (expected ${n}), duplicate-FPs ${duplicated.buckets.duplicate} (expected 1)`]);

  const untagged = scoreRows([...perfect, { tag: "" }, { tag: "N/A" }], groundTruth);
  checks.push(["untagged/N-A rows are FPs under tag-only scoring", untagged.buckets.untagged === 2,
    `untagged-FPs ${untagged.buckets.untagged} (expected 2) — see the bucket note in scoreRows()`]);

  const cased = scoreRows([...groundTruth.uniqueTags].map((tag) => ({ tag: tag.toLowerCase() })), groundTruth);
  checks.push(["matching is case-insensitive", cased.recall === 1,
    `R ${cased.recall.toFixed(3)} — expected 1.000`]);

  console.log("SELF-TEST\n");
  let failed = 0;
  for (const [name, passed, detail] of checks) {
    if (!passed) failed += 1;
    console.log(`  ${passed ? "PASS" : "FAIL"}  ${name.padEnd(44)} ${detail}`);
  }
  console.log(`\n  ${failed === 0 ? "All checks passed." : `${failed} check(s) FAILED — do not trust this scorer's output.`}`);
  return failed === 0;
}

// ── Main ─────────────────────────────────────────────────────────────────────
// Everything below runs ONLY when this file is the CLI entry point. Without this guard, `import`ing
// `scoreRows` for a test would execute the whole scorer — read the answer key, print a report, and
// call process.exit(). A module that reads the register must be inert on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

function main() {
const xlsxPath = process.env.GROUND_TRUTH_XLSX;
if (!xlsxPath) {
  console.error("GROUND_TRUTH_XLSX is not set. It must point at the manager's register .xlsx.");
  console.error("The register is confidential client material and is NOT in this repo (see .gitignore).");
  process.exit(2);
}

const groundTruth = loadGroundTruth(xlsxPath);

console.log("GROUND TRUTH");
console.log(`  register rows                 ${groundTruth.totalRows}`);
console.log(`  rows with Tag = N/A           ${groundTruth.naRows}   (unmatchable by tag by construction)`);
console.log(`  rows carrying a tag           ${groundTruth.taggedRows}`);
console.log(`  DISTINCT tags                 ${groundTruth.uniqueTags.size}   <- the recall denominator`);
if (groundTruth.duplicatedTags.length) {
  console.log(`  tags on >1 row                ${groundTruth.duplicatedTags.join(", ")}`);
  console.log(`                                (${groundTruth.taggedRows} tagged rows carry only ${groundTruth.uniqueTags.size} distinct tags — tag-based`);
  console.log(`                                 matching cannot separate those rows, so recall is /${groundTruth.uniqueTags.size}, never /${groundTruth.taggedRows}.)`);
}
console.log();

if (process.argv.includes("--self-test")) {
  process.exit(selfTest(groundTruth) ? 0 : 1);
}

const jsonlPath = process.argv[2];
if (!jsonlPath || jsonlPath.startsWith("--")) {
  console.error("Usage: node scripts/scoreGroundTruth.mjs <harness.jsonl> [--doc LABEL]");
  console.error("       node scripts/scoreGroundTruth.mjs --self-test");
  process.exit(2);
}

const docIndex = process.argv.indexOf("--doc");
const docFilter = docIndex >= 0 ? process.argv[docIndex + 1] : "DOC-EXAMPLE";

const allRecords = fs.readFileSync(jsonlPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const records = allRecords.filter((record) => record.label === docFilter);

if (!records.length) {
  console.error(`No records for doc "${docFilter}" in ${jsonlPath}.`);
  console.error(`The ground truth describes ONE document; scoring any other document against it is meaningless.`);
  console.error(`Labels present: ${[...new Set(allRecords.map((record) => record.label))].join(", ")}`);
  process.exit(2);
}

const withRows = records.filter((record) => !record.error && Array.isArray(record.rows));
const missingRows = records.filter((record) => !record.error && !Array.isArray(record.rows));
const failed = records.filter((record) => record.error);

if (missingRows.length) {
  console.error(`${missingRows.length} record(s) carry no "rows" array — the harness was run without --tags.`);
  console.error(`Re-run: node scripts/precisionHarness.mjs --docs ${docFilter} --tags --jsonl <path>`);
  process.exit(2);
}

console.log(`SCORED: ${docFilter}, ${withRows.length} run(s)${failed.length ? `  [${failed.length} run(s) FAILED: ${failed[0].error}]` : ""}\n`);

const scores = withRows.map((record) => ({ label: String(record.run ?? "run"), score: scoreRows(record.rows, groundTruth) }));
for (const { label, score } of scores) reportRun(label, score);

if (scores.length > 1) {
  const precisions = scores.map((entry) => entry.score.precision);
  const recalls = scores.map((entry) => entry.score.recall);
  const rowCounts = scores.map((entry) => entry.score.rows);
  console.log(`\nN=${scores.length} MEAN`);
  console.log(`  precision  ${mean(precisions).toFixed(3)}  (spread ${spread(precisions).toFixed(3)} over ${scores.length} runs, denominator = that run's row count)`);
  console.log(`  recall     ${mean(recalls).toFixed(3)}  (spread ${spread(recalls).toFixed(3)} over ${scores.length} runs, denominator = ${groundTruth.uniqueTags.size} distinct GT tags)`);
  console.log(`  rows       ${mean(rowCounts).toFixed(1)}  (spread ${spread(rowCounts)})`);
  console.log(`\n  A single sweep's spread IS its noise floor. A delta smaller than the spread is not a`);
  console.log(`  result — it is the same run twice. Quote the spread whenever you quote the mean.`);

  // Union across runs: the ceiling any any-hit recovery strategy could reach on this sweep.
  const unionTags = new Set();
  for (const record of withRows) {
    for (const row of record.rows) {
      const tag = normalizeTag(row?.tag);
      if (groundTruth.uniqueTags.has(tag)) unionTags.add(tag);
    }
  }
  const best = Math.max(...scores.map((entry) => entry.score.tp));
  console.log(`\nUNION over ${scores.length} runs`);
  console.log(`  recall     ${rate(unionTags.size / groundTruth.uniqueTags.size, unionTags.size, groundTruth.uniqueTags.size)}   (best single run: ${best}/${groundTruth.uniqueTags.size})`);
  console.log(`  Union >= best single run ALWAYS (any-hit). It is a ceiling on recovery, not a measurement of it.`);
}

const everMissed = [...groundTruth.uniqueTags]
  .filter((tag) => !withRows.some((record) => record.rows.some((row) => normalizeTag(row.tag) === tag)));
console.log(`\nNEVER RECOVERED IN ANY RUN: ${everMissed.length}/${groundTruth.uniqueTags.size} distinct GT tags`);
if (everMissed.length) {
  console.log(`  ${everMissed.slice(0, 20).join(", ")}${everMissed.length > 20 ? `, … (+${everMissed.length - 20} more)` : ""}`);
}
console.log(`\n  These are the recall work-list. A tag missed by EVERY run is a systematic miss, not variance.`);
}
