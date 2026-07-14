# Agreement-curve measurement — raw evidence

This directory holds the **raw observations** behind the multi-run review layer
(`server/lib/stages/reviewCompiler.js`) and the parameters it hardcodes. It exists so that
every empirical claim made in that file's comments can be re-checked from the repo, by
anyone, without paying for the API again.

## Why this directory exists at all

The original sweep (2026-07-12) was real and correctly run, but its raw output was written
to a **session scratchpad under `/private/tmp`** and never committed. The analysis script
lived there too. The result: `reviewCompiler.js` cited precise figures ("K=8 sweep",
"Jaccard 0.867 → 0.611", "singletons are 36-39%") that **could not be verified from
anywhere in the repository**, and `data/` is gitignored so it was not a valid home either.

Unverifiable-but-true is indistinguishable from invented, and it cost a later session a
full forensic pass through the session transcripts to establish which it was. Measurements
that justify a hardcoded constant must live next to the code that depends on them.

## Files

| File | Contents |
|---|---|
| `curve_01064.json` | K=8 runs, 39 candidates (small, noisy document) |
| `curve_01067.json` | K=8 runs, 70 candidates (small, well-behaved) |
| `curve_01066.json` | K=8 runs, 170 candidates (large, the instability worst-case) |

Each file: `{ label, candidates, K, wallMs, runs: [ { run, candidates, aiResults,
registerRows, untraceable, elapsedMs, observed: [ { candidateId, tag, category,
confidence } ] } ] }`.

`observed` is the per-run set of `candidateId`s that produced a register-eligible row. That
is the whole point of the sweep: every stage before the LLM call is deterministic (identical
candidate counts across 30+ prior runs), so `candidateId` is a valid cross-run join key and
the LLM validation call is the only source of variance.

## Reproducing

Analysis only — free, no API calls, safe to re-run:

```bash
node scripts/agreementCurveAnalysis.mjs
```

Re-collecting the raw data — **costs money** (one full LLM validation call per run, per
document) and is only necessary if the model, prompt, or candidate generation changes:

```bash
node --env-file=.env scripts/agreementCurve.mjs --doc 01066 --runs 8 \
  --out docs/measurements/agreement-curve/curve_01066.json
```

## What the data is used to decide

The sweep answers one question: **if two reviewers each ran N runs of the same document,
how much of their compiled output would agree?** That is a Jaccard between two *disjoint*
n-run samples, which is why evaluating a given N requires `K >= 2N` runs — and why 01066 at
K=5 could not validate N=3 until it was extended to K=8.

Saturation ("how many candidates does the union find") deliberately does **not** decide N:
it rises monotonically with N, so it can only ever argue for N = infinity.

See the CHANGELOG entry dated 2026-07-12 for the derived values and the reasoning.
