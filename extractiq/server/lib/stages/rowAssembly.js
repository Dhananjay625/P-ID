import { normalizeConfidenceScore } from "../confidence.js";
import { repairTag } from "../tagRepair.js";
import { isAllowedTag } from "../validation.js";

// A model self-rejection is a CONTRADICTION when the model simultaneously claims high confidence and
// supplies a well-formed tag. It cannot coherently say "I read 360.1.RB.585 and I am 95% sure" and
// "no readable register item type is visible" at once. 85 is the same bar the deterministic gate uses
// to grant `pending_review`, so a contradiction is exactly: confident enough to auto-pass, yet
// self-rejecting.
const CONTRADICTION_CONFIDENCE = 85;

// Row-assembly stage.
//
// Turns one LLM `AiResult` plus its deterministic-gate `Validation` into a
// `ValidatedRow` (see stages/contracts.js). Extracted from pipeline.js's inline
// per-result loop so the review-status / rejection-merge logic can be unit-tested
// without a database or a live model call.
//
// Behaviour is IDENTICAL to the previous inline block — trusted structural fields
// (documentId, pageNumber, ids) are injected by the orchestrator, never taken
// from the model's echoed output.
//
// @param {{ aiResult: import("./contracts.js").AiResult,
//           page: import("./contracts.js").PageContext,
//           validation: import("./contracts.js").Validation,
//           documentId: string,
//           ids?: { valId?: string, aiResultId?: string, candidateId?: string } }} args
// @returns {import("./contracts.js").ValidatedRow}
export function assembleValidatedRow({ aiResult, page, validation, documentId, tagRepair, ids = {} }) {
  // The tag is repaired BEFORE the deterministic gate now (pipeline.js), so the gate judges the
  // corrected tag rather than the raw OCR glyph-corruption. The orchestrator therefore passes the
  // repair it already performed; we reuse it rather than repeating the work, which also keeps the
  // `tagRepaired` / `tagCorrection` audit trail truthful.
  //
  // Fallback to repairing here when no `tagRepair` is supplied, so direct callers (tests, the
  // precision harness) keep working. Repair is idempotent — an already-valid tag is returned
  // unchanged with `repaired: false` — so the fallback cannot double-correct.
  const repair = tagRepair || repairTag(aiResult.tag);

  // TWO DIFFERENT CLAIMS, TWO DIFFERENT FIELDS. Conflating them was the 2026-07-14 hard-delete bug.
  //
  //   validation.rejectedReason  — the DETERMINISTIC gate (validation.js). Objective, reproducible,
  //                                AUTHORITATIVE: this and only this may remove a row from the register.
  //   aiResult.rejectedReason    — the MODEL's free-text doubt. Non-deterministic and, as measured,
  //                                frequently self-contradictory. ADVISORY ONLY: it can flag a row for a
  //                                human, but it can never delete one.
  //
  // Previously both were joined into `rejectedReason`, and isRegisterReviewItem drops any row with a
  // non-empty value there — so a sentence from the model silently destroyed the row. On the
  // ground-truth document that deleted 28 REAL register components in a single run, each one rated
  // 85-96% confident with a correct tag. See tests/modelSelfRejection.test.js.
  const confidence = normalizeConfidenceScore(aiResult.confidence);
  const modelRejectionNote = String(aiResult.rejectedReason || "").trim();
  const hasValidTag = Boolean(repair.tag && isAllowedTag(repair.tag));

  // The contradiction guard: the model is confident, read a well-formed tag, and rejected it anyway.
  // Surfaced rather than resolved — we cannot tell from here which half of the model's claim is wrong,
  // so a human decides. Logged by pipeline.js for future prompt-tuning (deferred item).
  const modelContradiction = Boolean(modelRejectionNote) && confidence >= CONTRADICTION_CONFIDENCE && hasValidTag;

  // Any model doubt at all routes to needs_attention: the row stays in the register, visibly flagged,
  // rather than vanishing. `needsReview` and a failing gate keep their existing meaning.
  const needsAttention = Boolean(aiResult.needsReview) || !validation.ok || Boolean(modelRejectionNote);

  return {
    id: ids.valId,
    aiResultId: ids.aiResultId,
    // Join key for the multi-run review layer. Injected by the orchestrator, which
    // resolves the model's echoed id against the real candidate set first — the echo
    // is model output, so it is not trusted as a structural field.
    candidateId: ids.candidateId,
    documentId,
    pageNumber: page.pageNumber,
    sourceTileId: aiResult.sourceTileId,
    sourceTileIds: [aiResult.sourceTileId].filter(Boolean),
    category: aiResult.category,
    tag: repair.tag,
    // Kept so a reviewer can always see that the tag on screen is not literally what OCR read,
    // and what it was changed from. A silent rewrite of a reviewer-facing identifier would be
    // indistinguishable from a hallucination.
    tagRepaired: repair.repaired,
    tagCorrection: repair.correction,
    description: aiResult.description,
    bbox: validation.bbox,
    evidenceText: aiResult.evidenceText,
    confidence,
    reviewStatus: needsAttention ? "needs_attention" : validation.reviewStatus,
    // AUTHORITATIVE. Only the deterministic gate may write here, because only this field deletes.
    rejectedReason: validation.rejectedReason || "",
    // ADVISORY. The model's doubt, preserved verbatim for the reviewer. Never deletes a row.
    modelRejectionNote,
    modelContradiction,
    methaneRelevance: aiResult.methaneRelevance || "Unclear",
    methaneReasoning: aiResult.methaneReasoning || ""
  };
}
