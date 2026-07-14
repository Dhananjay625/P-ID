// Path B stage contracts.
//
// Path B (the OCR-first pipeline in server/lib/pipeline.js) is a linear chain of
// stages. Each stage has a STABLE input/output shape documented here as a JSDoc
// typedef, so that:
//   - any stage can be unit-tested in isolation with fixture data conforming to
//     its input typedef (see tests/stages.test.js), and
//   - a future stage that produces `Candidate[]` (e.g. a VLM-based candidate
//     source) can be added or swapped without touching unrelated stages, as long
//     as it honours the `Candidate` contract.
//
// This module is documentation + light runtime guards only. It intentionally
// holds NO detection/validation logic — behaviour lives in the stage modules.
//
// Stage order and the contract at each boundary:
//
//   renderDocumentToImages   ->  PageRender[]        (preprocess.js)
//   runOCR (per tile)        ->  OcrResult[]         (ocr.js)
//   detectPageSymbols        ->  SymbolDetection[]   (symbolDetection.js)
//   generateCandidates       ->  Candidate[]         (candidates.js)
//   validateCandidatesWithAI ->  AiResult[]          (openaiValidation.js)
//   validateExtractionResult ->  Validation          (validation.js)
//   assembleValidatedRow     ->  ValidatedRow        (stages/rowAssembly.js)
//   mergeDuplicateDetections ->  ValidatedRow[]      (duplicateMerge.js)
//   mapReviewItemToLegacyRow ->  RegisterRow         (pipeline.js)

/**
 * @typedef {Object} Bbox   Pixel-space box on a rendered page.
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 */

/**
 * @typedef {Object} PageContext  The subset of a rendered page every stage needs.
 * @property {string} documentId
 * @property {number} pageNumber
 * @property {number} imageWidth
 * @property {number} imageHeight
 * @property {string} [imagePath]
 */

/**
 * @typedef {Object} OcrResult  One OCR text box (ocr.js output).
 * @property {string} id
 * @property {string} documentId
 * @property {number} pageNumber
 * @property {string} [sourceTileId]
 * @property {string} rawText
 * @property {string} cleanedText
 * @property {Bbox} bbox
 * @property {number} confidence   0-1 or 0-100; normalized downstream.
 */

/**
 * @typedef {Object} SymbolDetection  One detected shape (symbolDetection.js output).
 * @property {"instrument_circle"|"valve_or_inline_symbol"|string} type
 * @property {Bbox} bbox
 * @property {number} confidence
 * @property {string} documentId
 * @property {number} pageNumber
 */

/**
 * @typedef {Object} Candidate  A register-row candidate (candidates.js output).
 *   This is the swap point: any candidate SOURCE must emit this shape.
 * @property {string} id
 * @property {string} documentId
 * @property {number} pageNumber
 * @property {string} [sourceTileId]
 * @property {string} text
 * @property {string} cleanedText
 * @property {Bbox} bbox
 * @property {number} confidence
 * @property {string} candidateType
 * @property {string} nearbyText
 * @property {string} sourceKind
 * @property {string} evidenceStrategy
 */

/**
 * @typedef {Object} AiResult  One LLM-validated candidate (openaiValidation.js).
 * @property {string} id            Echoes the candidate id.
 * @property {string} category
 * @property {string} tag
 * @property {string} description
 * @property {Bbox} bbox
 * @property {string} evidenceText
 * @property {number} confidence
 * @property {boolean} needsReview
 * @property {string} rejectedReason
 * @property {string} [sourceTileId]
 * @property {string} [methaneRelevance]
 * @property {string} [methaneReasoning]
 */

/**
 * @typedef {Object} Validation  Deterministic-gate verdict (validation.js).
 * @property {boolean} ok
 * @property {Bbox} bbox            Clamped-to-page box.
 * @property {"pending_review"|"needs_attention"} reviewStatus
 * @property {string} rejectedReason  Comma-joined reasons, "" when ok.
 */

/**
 * @typedef {Object} ValidatedRow  A review item (rowAssembly.js / dedupe output).
 * @property {string} id
 * @property {string} [aiResultId]
 * @property {string} [candidateId]  The Candidate this row came from. Stable across
 *   runs (every stage up to generateCandidates is deterministic), so it is the join
 *   key the multi-run review layer compiles on. See stages/reviewCompiler.js.
 * @property {string} documentId
 * @property {number} pageNumber
 * @property {string} [sourceTileId]
 * @property {string[]} sourceTileIds
 * @property {string} category
 * @property {string} tag
 * @property {string} description
 * @property {Bbox} bbox
 * @property {string} evidenceText
 * @property {number} confidence
 * @property {string} reviewStatus
 * @property {string} rejectedReason
 * @property {string} methaneRelevance
 * @property {string} methaneReasoning
 */

// Minimal runtime guards — cheap boundary checks a stage or its test can call to
// assert an input honours the contract, without pulling in a schema library.

/** @param {any} value @returns {boolean} */
export function isBbox(value) {
  return Boolean(value) && ["x", "y", "width", "height"].every((k) => Number.isFinite(Number(value[k])));
}

/** @param {any} value @returns {boolean} */
export function isCandidate(value) {
  return Boolean(value) &&
    typeof value.id === "string" &&
    typeof value.cleanedText === "string" &&
    typeof value.candidateType === "string" &&
    isBbox(value.bbox);
}

/** @param {any} value @returns {boolean} */
export function isAiResult(value) {
  return Boolean(value) &&
    typeof value.category === "string" &&
    "tag" in value &&
    isBbox(value.bbox) &&
    Number.isFinite(Number(value.confidence));
}
