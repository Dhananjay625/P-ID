// Derives N and the agreement-band thresholds from the raw K-run sweeps in
// docs/measurements/agreement-curve/. Pure analysis: reads the persisted observations,
// makes no API calls, and is safe to re-run at any time.
//
// The question this answers is NOT "how many candidates do N runs find" (saturation
// always improves with N, so it can only ever argue for N=infinity). It is:
//
//   If two reviewers each independently ran N runs on the same document, how much of
//   their compiled output would agree?
//
// That is a Jaccard between two DISJOINT n-run samples, which is why the sweep needed
// K >= 2N runs to evaluate a given N. It is measured per REGISTER BAND, because the
// compiler does not publish one undifferentiated set — it bands rows by agreement, and
// a band is only worth trusting if it is reproducible.
//
// Usage: node scripts/agreementCurveAnalysis.mjs
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = path.join(import.meta.dirname, "..", "docs", "measurements", "agreement-curve");
const DOCS = ["01064", "01067", "01066"];

// The ratio thresholds an earlier revision of reviewCompiler.js used. Kept here as the
// REJECTED baseline so the comparison below stays runnable and the rejection stays
// auditable: >=0.8 measured worst on all three documents and has been removed from the
// compiler, which now bands by run COUNT (unanimous / strict majority) instead.
const CURRENT_HIGH = 0.8;
const CURRENT_MEDIUM = 0.5;

const combinations = (arr, k) => {
  if (k === 0) return [[]];
  if (arr.length < k) return [];
  const [head, ...rest] = arr;
  return [...combinations(rest, k - 1).map((c) => [head, ...c]), ...combinations(rest, k)];
};

const jaccard = (a, b) => {
  const union = new Set([...a, ...b]).size;
  if (union === 0) return 1; // two empty bands agree vacuously
  return [...a].filter((x) => b.has(x)).length / union;
};

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

// The set of candidateIds a compilation of `runIdx` runs would publish in a given band.
// Mirrors reviewCompiler.compileReviewRuns: agreement = runsValidated / runsTotal.
const bandSet = (sets, runIdx, minAgreement) => {
  const count = new Map();
  for (const i of runIdx) for (const id of sets[i]) count.set(id, (count.get(id) || 0) + 1);
  const out = new Set();
  for (const [id, c] of count) if (c / runIdx.length >= minAgreement) out.add(id);
  return out;
};

// Mean Jaccard over every pair of disjoint n-run samples drawn from K runs.
const stability = (sets, n, minAgreement) => {
  const K = sets.length;
  if (2 * n > K) return null; // cannot draw two disjoint n-run samples
  const scores = [];
  for (const left of combinations([...Array(K).keys()], n)) {
    const remaining = [...Array(K).keys()].filter((i) => !left.includes(i));
    for (const right of combinations(remaining, n)) {
      scores.push(jaccard(bandSet(sets, left, minAgreement), bandSet(sets, right, minAgreement)));
    }
  }
  return { j: mean(scores), pairs: scores.length };
};

// Mean band population over all n-subsets — the reviewer's actual workload at this N.
const bandLoad = (sets, n, minAgreement) => {
  const K = sets.length;
  const sizes = combinations([...Array(K).keys()], n).map((idx) => bandSet(sets, idx, minAgreement).size);
  return mean(sizes);
};

const fmt = (x, d = 3) => (x === null || x === undefined ? "  --  " : x.toFixed(d));

for (const label of DOCS) {
  const file = path.join(DATA_DIR, `curve_${label}.json`);
  if (!fs.existsSync(file)) continue;
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const runs = data.runs.filter((r) => !r.error);
  const K = runs.length;
  const sets = runs.map((r) => new Set(r.observed.map((o) => o.candidateId)));

  const everSeen = new Set(sets.flatMap((s) => [...s]));
  console.log(`\n${"=".repeat(88)}`);
  console.log(`${label} — ${data.candidates} candidates, K=${K} runs, ${everSeen.size} ever validated`);
  console.log(`  rows/run: ${runs.map((r) => r.registerRows).join(", ")}`);
  console.log("=".repeat(88));

  // How reproducible is each band, as N grows? This is the number that picks N.
  console.log(`\n  REPRODUCIBILITY — mean Jaccard between two reviewers each running N runs`);
  console.log(`    ${"N".padEnd(4)} ${"any-hit".padStart(9)} ${"med>=0.5".padStart(9)} ${"high>=0.8".padStart(10)}  ${"pairs".padStart(6)}`);
  for (let n = 1; 2 * n <= K; n++) {
    const any = stability(sets, n, Number.EPSILON); // seen in >=1 run
    const med = stability(sets, n, CURRENT_MEDIUM);
    const high = stability(sets, n, CURRENT_HIGH);
    console.log(
      `    ${String(n).padEnd(4)} ${fmt(any?.j).padStart(9)} ${fmt(med?.j).padStart(9)} ${fmt(high?.j).padStart(10)}  ${String(any?.pairs ?? "-").padStart(6)}`
    );
  }

  // What each band actually costs a reviewer, and yields as pseudo-labels.
  console.log(`\n  BAND POPULATION — mean rows per band at each N (of ${everSeen.size} ever-seen)`);
  console.log(`    ${"N".padEnd(4)} ${"high".padStart(6)} ${"medium".padStart(7)} ${"low".padStart(6)} ${"total".padStart(6)}   (low = forced needs_attention)`);
  for (let n = 1; n <= K; n++) {
    const total = bandLoad(sets, n, Number.EPSILON);
    const high = bandLoad(sets, n, CURRENT_HIGH);
    const med = bandLoad(sets, n, CURRENT_MEDIUM) - high;
    console.log(
      `    ${String(n).padEnd(4)} ${fmt(high, 1).padStart(6)} ${fmt(med, 1).padStart(7)} ${fmt(total - high - med, 1).padStart(6)} ${fmt(total, 1).padStart(6)}`
    );
  }

  // The 0.8 threshold does not mean the same thing at every N: it lands between
  // achievable agreement values differently, so the HIGH band can be STRICTER at N=4
  // than at N=5. Surface that rather than hiding it.
  console.log(`\n  THRESHOLD BEHAVIOUR — which k-of-N land in 'high' (>=${CURRENT_HIGH}) vs 'medium' (>=${CURRENT_MEDIUM})`);
  for (let n = 2; n <= Math.min(K, 6); n++) {
    const bands = [];
    for (let k = n; k >= 1; k--) {
      const a = k / n;
      bands.push(`${k}/${n}=${a.toFixed(2)}:${a >= CURRENT_HIGH ? "H" : a >= CURRENT_MEDIUM ? "M" : "L"}`);
    }
    console.log(`    N=${n}: ${bands.join("  ")}`);
  }

  // POLICY COMPARISON. The ratio thresholds above shift meaning as N changes. Count-based
  // bands (unanimous / strict majority) are N-invariant by construction. Which actually
  // reproduces better? Measure, do not assume. At N=3 the two policies are identical by
  // definition (3/3 and 2/3), so any difference only appears at N=2 and N>=4 — which is
  // exactly where the ratio bands misbehave.
  const UNANIMOUS = (k, n) => k === n;
  const STRICT_MAJORITY = (k, n) => k > n / 2;
  const RATIO_HIGH = (k, n) => k / n >= CURRENT_HIGH;
  const RATIO_MED = (k, n) => k / n >= CURRENT_MEDIUM;

  const bandSetBy = (sets, runIdx, predicate) => {
    const count = new Map();
    for (const i of runIdx) for (const id of sets[i]) count.set(id, (count.get(id) || 0) + 1);
    const out = new Set();
    for (const [id, c] of count) if (predicate(c, runIdx.length)) out.add(id);
    return out;
  };
  const stabilityBy = (sets, n, predicate) => {
    if (2 * n > K) return null;
    const scores = [];
    for (const left of combinations([...Array(K).keys()], n)) {
      const remaining = [...Array(K).keys()].filter((i) => !left.includes(i));
      for (const right of combinations(remaining, n)) {
        scores.push(jaccard(bandSetBy(sets, left, predicate), bandSetBy(sets, right, predicate)));
      }
    }
    return mean(scores);
  };

  console.log(`\n  POLICY COMPARISON — Jaccard of the AUTO-INCLUDED set (rows not forced to needs_attention)`);
  console.log(`    ${"N".padEnd(4)} ${"ratio>=0.5".padStart(11)} ${"strict-maj".padStart(11)}  |  ${"ratio>=0.8".padStart(11)} ${"unanimous".padStart(10)}`);
  for (let n = 1; 2 * n <= K; n++) {
    console.log(
      `    ${String(n).padEnd(4)} ${fmt(stabilityBy(sets, n, RATIO_MED)).padStart(11)} ${fmt(stabilityBy(sets, n, STRICT_MAJORITY)).padStart(11)}  |  ` +
      `${fmt(stabilityBy(sets, n, RATIO_HIGH)).padStart(11)} ${fmt(stabilityBy(sets, n, UNANIMOUS)).padStart(10)}`
    );
  }
}
