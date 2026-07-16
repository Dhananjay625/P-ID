// Multi-run review layer: compiles N independent validation runs into one register.
//
// WHY THIS EXISTS
// Every stage up to generateCandidates is deterministic (verified: identical candidate
// counts across 30+ runs of the same document). ALL run-to-run variance comes from the
// LLM validation call. So the same candidate can be validated in run 3 and dropped in
// run 1, which is why a document's register row count can swing 30 -> 197 on identical
// input. `candidateId` is therefore a stable join key across runs, and how OFTEN a
// candidate survives is a real signal — not noise to be averaged away.
//
// This module deliberately does NOT reuse duplicateMerge.js. That is a fuzzy SPATIAL
// dedup (tag/text similarity + box geometry) for collapsing two detections of one
// element WITHIN a run. Cross-run compilation is an EXACT-KEY aggregation: the same
// candidateId in run 1 and run 3 is the same candidate by definition, so re-deriving
// that identity via a similarity test could only introduce error. duplicateMerge still
// runs — AFTER this stage — in its existing role.
//
// RECONCILIATION: AGREEMENT-AS-A-SIGNAL, NOT A HARD CUTOFF
// Nothing is silently discarded. Every candidate validated in >=1 run reaches the
// register carrying the agreement rate that produced it, so a reviewer sees
// "3/3 runs agreed" vs "1/3 runs agreed" instead of trusting a coin-flip.
//
// WHERE THE BANDS COME FROM
// Raw observations: docs/measurements/agreement-curve/ (K=8 runs x 3 documents).
// Re-derive at any time, free, no API calls: node scripts/agreementCurveAnalysis.mjs
// Deliberately NOT restating the full table here — inline stats rot. The decisions it
// drives, and the ONLY claims this file relies on:
//
//   1. STRICT MAJORITY is the best auto-include gate, on every document tested. At N=3
//      the mean Jaccard between two independent reviewers' compiled output is 1.000
//      (01067), 0.636 (01064), 0.609 (01066) — best or effectively tied on all three.
//   2. A 0.8 RATIO GATE IS THE WORST, on every document tested (0.932 / 0.414 / 0.482).
//      It is not used. An earlier revision of this file used it as the "safe to
//      auto-include" band; that value was never derived from the curve, and the curve
//      contradicts it.
//   3. THE MINORITY BAND IS KEPT, not discarded, because it is exactly the uncertain
//      content a human must adjudicate, and exactly where scarce labelling effort is
//      worth spending. Discarding it would destroy the signal we paid N runs to obtain.
//
// A claim that did NOT survive re-measurement, recorded so it is not reintroduced:
// "any-hit inclusion gets worse as N grows" is TRUE ONLY ON 01067 (J 0.867 -> 0.611).
// On 01064 (0.522 -> 0.763) and 01066 (0.480 -> 0.642) it IMPROVES. It is a property of
// one document, not a law. Any-hit is still not the auto-include gate — majority beats
// it — but not for that reason.
//
// HONEST LIMIT: N runs do not make an unstable document stable. On 01066 two reviewers
// each running N=3 still agree only ~61%. The review layer makes that instability VISIBLE
// and bands it; it does not cure it. The value is the visibility and the pseudo-label
// yield, not a fix.
//
// The compiled agreement rate is also the seed label signal for the eventual move off
// the paid API: unanimous rows are near-free pseudo-labels, and the disagreement band
// is where human labelling should be aimed.

/** @typedef {import("./contracts.js").ValidatedRow} ValidatedRow */

// Bands are defined by RUN COUNTS, not by a ratio threshold.
//
// A fixed ratio does not mean the same thing at different N: >=0.8 demands unanimity at
// N=3 and N=4 (3/3, 4/4) but only 4/5 at N=5, and >=0.5 admits a 2/4 coin-flip TIE as a
// "majority" at N=4. Count predicates are N-invariant by construction, so a band means
// the same thing at every N. At the recommended N=3 this is byte-identical to the ratio
// bands it replaces (3/3 high, 2/3 medium, 1/3 low) — no behaviour change at the default,
// only coherence everywhere else.
//
// `unanimous` is the pseudo-label band: every run agreed. `majority` is STRICT (k > N/2),
// so a tie is never auto-included.
export const isUnanimous = (runsValidated, runsTotal) => runsValidated === runsTotal;
export const isMajority = (runsValidated, runsTotal) => runsValidated > runsTotal / 2;

/**
 * @param {number} runsValidated
 * @param {number} runsTotal
 * @returns {"high"|"medium"|"low"}
 */
export function agreementLevel(runsValidated, runsTotal) {
  if (isUnanimous(runsValidated, runsTotal)) return "high";
  if (isMajority(runsValidated, runsTotal)) return "medium";
  return "low";
}

// Most frequent non-empty value; ties broken by first-seen (stable, no RNG).
function modal(values) {
  const counts = new Map();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

const mean = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0);

// Recovery strategy: which agreement bands are ADMITTED to the register.
//
//   "union"    — ANY-HIT. Every candidate validated in >=1 run is admitted, minority rows
//                included and flagged (recoveredByUnion), not excluded. This is the default
//                and the shipped behaviour. It is the correct strategy for THIS pipeline's
//                failure mode: a collapse can only ever DELETE real rows (candidates
//                originate solely from OCR — the LLM cannot fabricate a component that is not
//                on the drawing), so a row that survived even one run is a real OCR-backed
//                candidate a collapse dropped elsewhere. Excluding it would re-inflict the
//                collapse's damage. See CHANGELOG 2026-07-15 (union recovery).
//   "majority" — STRICT MAJORITY (k > N/2). Minority rows are DROPPED, not just flagged.
//                Kept as a selectable comparison strategy (the manager asked union be added
//                ALONGSIDE majority, not in place of it), and used to measure what union
//                recovers that majority would discard. NOT the default: on a collapse it
//                discards exactly the real rows union exists to rescue.
export const RECOVERY = Object.freeze({ UNION: "union", MAJORITY: "majority" });

/**
 * Compile N runs of the SAME document into one agreement-scored register.
 *
 * Rows the model returned with an id that could not be traced to a real candidate
 * (`candidateId` undefined — a hallucinated echo) cannot be joined across runs. They
 * are kept, but marked `agreementLevel: "unknown"` and forced to needs_attention rather
 * than being silently dropped or silently trusted.
 *
 * @param {ValidatedRow[][]} runs  One ValidatedRow[] per run. Length = N.
 * @param {{ recovery?: "union"|"majority" }} [options]  Admission strategy; defaults to union.
 * @returns {ValidatedRow[]} Compiled rows, each carrying agreement metadata.
 */
export function compileReviewRuns(runs, { recovery = RECOVERY.UNION } = {}) {
  const runCount = Array.isArray(runs) ? runs.length : 0;
  if (!runCount) return [];
  const admitMajorityOnly = recovery === RECOVERY.MAJORITY;

  /** @type {Map<string, { rows: ValidatedRow[], runsSeen: Set<number> }>} */
  const byCandidate = new Map();
  const untraceable = [];

  runs.forEach((rows, runIndex) => {
    // A single run can emit the same candidate more than once (the model does not hold a
    // strict 1:1 candidate->result mapping — 248 results from 170 candidates observed).
    // Agreement counts RUNS, not rows, so a candidate seen twice in one run still counts
    // once for that run; the extra row is left for the existing duplicate merge to absorb.
    for (const row of rows || []) {
      if (!row) continue;
      if (!row.candidateId) {
        untraceable.push(row);
        continue;
      }
      const entry = byCandidate.get(row.candidateId) || { rows: [], runsSeen: new Set() };
      entry.rows.push(row);
      entry.runsSeen.add(runIndex);
      byCandidate.set(row.candidateId, entry);
    }
  });

  const compiled = [];
  for (const [candidateId, entry] of byCandidate) {
    const runsValidated = entry.runsSeen.size;
    const agreement = runsValidated / runCount;
    const level = agreementLevel(runsValidated, runCount);
    // A row survives here only via any-hit union unless it reached strict majority. This is
    // the reviewer-facing "recovered from a minority of runs (k/N)" trust signal — surfaced,
    // never silent. Under the majority strategy these rows are dropped instead of flagged.
    const recoveredByUnion = !isMajority(runsValidated, runCount);
    if (admitMajorityOnly && recoveredByUnion) continue;

    // Reconcile the FIELDS too, not just presence: the model gives the same candidate
    // different tags across runs (3-11% of candidates observed), e.g.
    // "02.550.0.SDV.292" vs "007102.550.0.SDV.292". Taking the modal tag stops a single
    // unlucky run from deciding the row's identity.
    const tag = modal(entry.rows.map((r) => String(r.tag || "").trim())) || "";
    const category = modal(entry.rows.map((r) => r.category)) || "unknown";
    // Prefer a representative that actually carries the winning tag, so bbox/evidence
    // stay internally consistent with the tag we publish.
    const representative = entry.rows.find((r) => String(r.tag || "").trim() === tag && r.category === category)
      || entry.rows.find((r) => String(r.tag || "").trim() === tag)
      || entry.rows[0];

    compiled.push({
      ...representative,
      candidateId,
      tag,
      category,
      confidence: Math.round(mean(entry.rows.map((r) => Number(r.confidence) || 0))),
      runsValidated,
      runsTotal: runCount,
      agreement: Number(agreement.toFixed(3)),
      agreementLevel: level,
      recoveredByUnion,
      // Low agreement is a review signal, not a silent drop. Forcing needs_attention keeps
      // the row visible and puts it in front of a human instead of letting a coin-flip
      // decide. High/medium keep whatever the underlying run decided.
      reviewStatus: level === "low" ? "needs_attention" : representative.reviewStatus
    });
  }

  // Untraceable echoes are a 1-of-N sighting by nature — a minority row that only the union
  // strategy admits. Dropped under majority, kept-and-flagged under union.
  if (!admitMajorityOnly) {
    for (const row of untraceable) {
      compiled.push({
        ...row,
        runsValidated: 1,
        runsTotal: runCount,
        agreement: null,
        agreementLevel: "unknown",
        recoveredByUnion: true,
        reviewStatus: "needs_attention"
      });
    }
  }

  // Most-agreed first: the reviewer's attention lands on solid rows first, and the
  // low-agreement tail reads as an explicit work queue.
  return compiled.sort((a, b) => (b.agreement ?? -1) - (a.agreement ?? -1));
}

/**
 * Headline stats for a compiled set — what the UI and the changelog report.
 * @param {ValidatedRow[]} compiled
 */
export function summarizeAgreement(compiled) {
  const rows = compiled || [];
  const countOf = (level) => rows.filter((r) => r.agreementLevel === level).length;
  return {
    rows: rows.length,
    high: countOf("high"),
    medium: countOf("medium"),
    low: countOf("low"),
    unknown: countOf("unknown"),
    // Rows in the register ONLY because union admits minority survivors — the collapse
    // casualties a strict-majority strategy would have dropped. Reviewer-facing count.
    recovered: rows.filter((r) => r.recoveredByUnion).length,
    runsTotal: rows[0]?.runsTotal ?? 0
  };
}
