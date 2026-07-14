import { normalizeConfidenceScore } from "../confidence.js";
import { repairTag } from "../tagRepair.js";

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
export function assembleValidatedRow({ aiResult, page, validation, documentId, ids = {} }) {
  // Repair OCR corruption in the tag HERE — before duplicate merging and before the register
  // gate. Repairing later would let "360.1.RB.586" and "360.1.RB.58620" survive as two distinct
  // rows through the dedup stage, which keys on the tag. Grammar-driven only: see tagRepair.js.
  const repair = repairTag(aiResult.tag);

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
    confidence: normalizeConfidenceScore(aiResult.confidence),
    reviewStatus: aiResult.needsReview || !validation.ok ? "needs_attention" : validation.reviewStatus,
    rejectedReason: [aiResult.rejectedReason, validation.rejectedReason].filter(Boolean).join(", "),
    methaneRelevance: aiResult.methaneRelevance || "Unclear",
    methaneReasoning: aiResult.methaneReasoning || ""
  };
}
