import test from "node:test";
import assert from "node:assert/strict";
import { validateCandidatesWithAI, validateCandidatesWithOpenAI } from "../server/lib/openaiValidation.js";

const page = { documentId: "doc-1", pageNumber: 1, imageWidth: 2000, imageHeight: 1500, dpi: 240, rotation: 0 };

function makeCandidates(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `cand-${index + 1}`,
    documentId: "doc-1",
    pageNumber: 1,
    sourceTileId: "tile-1",
    sourceKind: "single_ocr_box",
    candidateType: "tag_text",
    text: `TAG-${index + 1}`,
    cleanedText: `TAG-${index + 1}`,
    bbox: { x: index, y: 0, width: 10, height: 10 },
    confidence: 80,
    nearbyText: "",
    evidenceStrategy: ""
  }));
}

function schemaValidResult(candidate) {
  return {
    id: candidate.id,
    documentId: candidate.documentId,
    pageNumber: candidate.pageNumber,
    sourceTileId: candidate.sourceTileId,
    category: "instrument",
    tag: candidate.cleanedText,
    description: "Test description",
    bbox: candidate.bbox,
    evidenceText: candidate.cleanedText,
    confidence: 90,
    reasoningShort: "Matches pattern.",
    needsReview: false,
    rejectedReason: ""
  };
}

function mockOpenAiFetchOnce(resultsToReturn) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ output_text: JSON.stringify({ results: resultsToReturn }) })
    };
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("validateCandidatesWithOpenAI sends all candidates when under the new default cap (250) and reports zero drop", async () => {
  const candidates = makeCandidates(200);
  const { calls, restore } = mockOpenAiFetchOnce(candidates.map(schemaValidResult));
  try {
    const result = await validateCandidatesWithOpenAI({ candidates, page, model: "test-model", apiKey: "test-key" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.input[0].content[0].text.match(/"id":"cand-/g).length, 200, "all 200 candidates should be in the prompt, not just the first 160");
    assert.equal(result.candidatesSent, 200);
    assert.equal(result.candidatesDroppedByCap, 0);
    assert.equal(result.results.length, 200);
  } finally {
    restore();
  }
});

test("validateCandidatesWithOpenAI still caps and reports the drop when candidates exceed the default (250)", async () => {
  const candidates = makeCandidates(300);
  const sentCandidates = candidates.slice(0, 250);
  const { restore } = mockOpenAiFetchOnce(sentCandidates.map(schemaValidResult));
  try {
    const result = await validateCandidatesWithOpenAI({ candidates, page, model: "test-model", apiKey: "test-key" });
    assert.equal(result.candidatesSent, 250);
    assert.equal(result.candidatesDroppedByCap, 50);
    assert.equal(result.results.length, 250);
  } finally {
    restore();
  }
});

test("validateCandidatesWithOpenAI reports candidatesUndercount when the model returns fewer results than it was sent", async () => {
  const candidates = makeCandidates(10);
  const partialResults = candidates.slice(0, 7).map(schemaValidResult);
  const { restore } = mockOpenAiFetchOnce(partialResults);
  try {
    const result = await validateCandidatesWithOpenAI({ candidates, page, model: "test-model", apiKey: "test-key" });
    assert.equal(result.candidatesSent, 10);
    assert.equal(result.candidatesUndercount, 3);
    assert.equal(result.candidatesOvercount, 0);
    assert.equal(result.results.length, 7);
  } finally {
    restore();
  }
});

test("validateCandidatesWithOpenAI reports candidatesOvercount when the model returns more results than it was sent", async () => {
  // Observed live on 2026-07-11: sending 190 real candidates for DOC-01066_PID.pdf
  // returned 210 schema-valid results — the model does not always keep a strict 1:1 mapping.
  const candidates = makeCandidates(10);
  const extraCandidate = { ...candidates[0], id: "cand-extra-1" };
  const overReturnedResults = [...candidates, extraCandidate].map(schemaValidResult);
  const { restore } = mockOpenAiFetchOnce(overReturnedResults);
  try {
    const result = await validateCandidatesWithOpenAI({ candidates, page, model: "test-model", apiKey: "test-key" });
    assert.equal(result.candidatesSent, 10);
    assert.equal(result.candidatesUndercount, 0);
    assert.equal(result.candidatesOvercount, 1);
    assert.equal(result.results.length, 11);
  } finally {
    restore();
  }
});

test("validateCandidatesWithAI (nvidia) batches through the full candidate set instead of stopping after the first 32", async () => {
  const candidates = makeCandidates(40);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const requestedIds = body.messages[1].content.match(/"id":"cand-\d+"/g) || [];
    calls.push(requestedIds.length);
    const batchIds = requestedIds.map((match) => match.match(/cand-(\d+)/)[1]);
    const batchResults = batchIds.map((numericId) => schemaValidResult(candidates[Number(numericId) - 1]));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: batchResults }) } }] })
    };
  };
  try {
    const result = await validateCandidatesWithAI({ candidates, page, provider: "nvidia", model: "test-model", apiKey: "test-key" });
    assert.equal(calls.length, 5, "40 candidates in batches of 8 should be 5 HTTP round-trips, not stop at 32/8=4");
    assert.equal(result.candidatesSent, 40, "nvidia should no longer be artificially capped to 32");
    assert.equal(result.candidatesDroppedByCap, 0);
    assert.equal(result.results.length, 40);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
