import path from "node:path";
import { generateCandidates } from "./candidates.js";
import { normalizeConfidenceScore } from "./confidence.js";
import { mergeDuplicateDetections } from "./duplicateMerge.js";
import { runOCR } from "./ocr.js";
import { validateCandidatesWithAI } from "./openaiValidation.js";
import { measureBlankCrop, renderDocumentToImages } from "./preprocess.js";
import { isRegisterComponent } from "./registerMembership.js";
import { deriveRegisterVocabulary } from "./registerVocabulary.js";
import { repairResult } from "./tagRepair.js";
import { compileReviewRuns, summarizeAgreement } from "./stages/reviewCompiler.js";
import { assembleValidatedRow } from "./stages/rowAssembly.js";
import { detectPageSymbols } from "./symbolDetection.js";
import {
  getDocument,
  getOverlays,
  insertAiResult,
  insertCandidate,
  insertCandidateAgreementLabel,
  insertOcrResult,
  insertPage,
  insertProcessingLog,
  insertSymbolDetection,
  insertTile,
  insertValidatedExtraction,
  makeId,
  replaceDocumentProcessingData
} from "./storage.js";
import { validateExtractionResult } from "./validation.js";

// Multi-run review mode is REVIEWER-INVOKED ONLY and must never become the default
// extraction path: each extra run is another full LLM validation call, so N runs cost
// ~N x the API spend. `reviewRuns` therefore defaults to 1 (single run, behaviour
// identical to before this feature existed) and is raised only when a reviewer
// explicitly asks for it via POST /api/documents/:id/review-runs. There is deliberately
// NO config/env default that could silently turn this on fleet-wide.
export const DEFAULT_REVIEW_RUNS = 1;

// N for review mode, DERIVED from docs/measurements/agreement-curve/ (K=8 x 3 documents;
// re-derive with `node scripts/agreementCurveAnalysis.mjs`). Reasoning:
//   - N must be ODD. At even N a strict majority is unreachable for a tied candidate
//     (2/4), so the tie falls to `low` and the extra run buys nothing but cost.
//   - N=3 is the largest odd N that K=8 can actually VALIDATE: judging a given N needs
//     two DISJOINT n-run samples, i.e. K >= 2N. N=5 would need K>=10, which we have not
//     measured — so N=5 is unjustified, not rejected.
//   - At N=3 the auto-include (strict-majority) set reaches mean Jaccard 1.000 on 01067,
//     0.636 on 01064, 0.609 on 01066 between two independent reviewers — a clear gain
//     over N=1 (0.867 / 0.522 / 0.480) on the two unstable documents.
// Raising this is a real cost decision: it is N x the LLM validation spend per document.
export const REVIEW_MODE_RUNS = 3;

// Safety cap only — NOT an empirical value. It bounds worst-case API spend per request;
// it happens to equal the sweep's K=8, which is a coincidence, not a derivation.
export const MAX_REVIEW_RUNS = 8;

export async function processDocument({ appRoot, db, documentId, documentFullPath, aiProvider = "openai", model, apiKey, baseUrl, reviewRuns = DEFAULT_REVIEW_RUNS }) {
  const runCount = Math.max(1, Math.min(MAX_REVIEW_RUNS, Number(reviewRuns) || DEFAULT_REVIEW_RUNS));
  const document = getDocument(db, documentId);
  if (!document) throw new Error("Document not found.");
  const log = (stage, message, details = {}, level = "info") => {
    insertProcessingLog(db, { documentId, stage, level, message, details });
  };

  log("upload", "Starting OCR-first document processing.", { documentFullPath });
  replaceDocumentProcessingData(db, documentId);

  let renderedPages;
  try {
    renderedPages = await renderDocumentToImages({ appRoot, document, sourcePath: documentFullPath });
    log("page_render", `Rendered ${renderedPages.length} page(s).`);
  } catch (error) {
    log("page_render", error.message, { code: error.code }, "error");
    throw error;
  }

  const finalRows = [];
  // One entry per page that actually ran a multi-run review sweep. Stays empty for a
  // normal single-run extraction, which is how the UI knows not to show agreement at all
  // rather than showing it as absent/zero.
  const reviewSweeps = [];
  for (const page of renderedPages) {
    insertPage(db, page);
    for (const tile of page.tiles || []) insertTile(db, tile);
    log("tile_creation", `Created ${(page.tiles || []).length} overlapping tile(s).`, { pageNumber: page.pageNumber });

    const ocrResults = [];
    for (const tile of page.tiles || []) {
      try {
        const tileResults = await runOCR({ appRoot, tile });
        tileResults.forEach((result) => insertOcrResult(db, result));
        ocrResults.push(...tileResults);
        log("ocr_processing", `OCR processed tile ${tile.id}.`, { count: tileResults.length });
      } catch (error) {
        log("ocr_processing", error.message, { code: error.code, tileId: tile.id }, "error");
        throw error;
      }
    }

    let symbolDetections = [];
    try {
      symbolDetections = await detectPageSymbols({ appRoot, page });
      symbolDetections.forEach((symbol) => insertSymbolDetection(db, {
        ...symbol,
        documentId: symbol.documentId || document.id,
        pageNumber: symbol.pageNumber || page.pageNumber
      }));
      log("symbol_detection", `Detected ${symbolDetections.length} visual symbol candidate(s).`, { pageNumber: page.pageNumber });
    } catch (error) {
      log("symbol_detection", "Visual symbol detection unavailable; continuing with OCR-only candidates.", {
        pageNumber: page.pageNumber,
        code: error.code || "",
        detail: error.message
      }, "warn");
    }

    const candidates = generateCandidates(ocrResults, { page, symbolDetections });
    candidates.forEach((candidate) => insertCandidate(db, candidate));
    log("candidate_generation", `Generated ${candidates.length} OCR/symbol-backed candidate(s).`, {
      pageNumber: page.pageNumber,
      candidatesGenerated: candidates.length,
      symbolDetections: symbolDetections.length
    });

    // The model echoes each candidate's id back on its result. That echo is model
    // output, so it is verified against the real candidate set before being used as a
    // structural field — an unrecognised (hallucinated) id resolves to undefined
    // rather than silently becoming a bogus join key for the multi-run review layer.
    const knownCandidateIds = new Set(candidates.map((candidate) => candidate.id));
    const resolveCandidateId = (echoedId) => (knownCandidateIds.has(echoedId) ? echoedId : undefined);

    // ONE independent validation pass. Every pass sees byte-identical input — candidate
    // generation is deterministic — so the LLM call is the only thing that varies between
    // passes, and that variance is exactly what the review layer measures.
    const runValidationPass = async () => {
      const aiResponse = await validateCandidatesWithAI({ candidates, page, provider: aiProvider, model, apiKey, baseUrl });
      if (aiResponse.skipped) {
        log("openai_request", aiResponse.reason, { pageNumber: page.pageNumber }, "warn");
        return null;
      }
      log("openai_response", `${aiProvider} validated ${aiResponse.results.length} candidate(s).`, {
        pageNumber: page.pageNumber,
        candidatesGenerated: candidates.length,
        candidatesSentToLlm: aiResponse.candidatesSent ?? null,
        candidatesValidatedReturned: aiResponse.results.length,
        candidatesDroppedByCap: aiResponse.candidatesDroppedByCap ?? 0,
        warning: aiResponse.reason || ""
      }, aiResponse.reason ? "warn" : "info");

      if (aiResponse.candidatesDroppedByCap) {
        log("candidate_validation_cap", `${aiResponse.candidatesDroppedByCap} candidate(s) were dropped before validation because they exceeded the ${aiProvider} batch cap.`, {
          pageNumber: page.pageNumber,
          candidatesGenerated: candidates.length,
          candidatesSentToLlm: aiResponse.candidatesSent,
          candidatesDroppedByCap: aiResponse.candidatesDroppedByCap
        }, "warn");
      }
      if (aiResponse.candidatesUndercount) {
        log("candidate_validation_undercount", `${aiProvider} returned ${aiResponse.candidatesUndercount} fewer result(s) than the ${aiResponse.candidatesSent} candidate(s) sent — the model did not return a result for every candidate it was given.`, {
          pageNumber: page.pageNumber,
          candidatesSentToLlm: aiResponse.candidatesSent,
          candidatesValidatedReturned: aiResponse.results.length,
          candidatesUndercount: aiResponse.candidatesUndercount
        }, "warn");
      }
      if (aiResponse.candidatesOvercount) {
        log("candidate_validation_overcount", `${aiProvider} returned ${aiResponse.candidatesOvercount} more result(s) than the ${aiResponse.candidatesSent} candidate(s) sent — the model did not keep a strict one-result-per-candidate mapping.`, {
          pageNumber: page.pageNumber,
          candidatesSentToLlm: aiResponse.candidatesSent,
          candidatesValidatedReturned: aiResponse.results.length,
          candidatesOvercount: aiResponse.candidatesOvercount
        }, "warn");
      }

      const validated = [];
      for (const result of aiResponse.results) {
        const aiId = makeId("ai");
        insertAiResult(db, {
          ...result,
          id: aiId,
          candidateId: result.id,
          documentId,
          pageNumber: page.pageNumber,
          raw: result
        });

        let blankMetrics = null;
        try {
          blankMetrics = await measureBlankCrop({ appRoot, pageImagePath: page.imagePath, bbox: result.bbox });
        } catch (error) {
          log("validation_rejection", "Blank crop metrics unavailable.", { resultId: result.id, detail: error.message }, "warn");
        }

        // Stage: REPAIR the tag (tagRepair.js) -> deterministic validation (validation.js)
        //     -> assemble row (stages/rowAssembly.js)
        //
        // ORDER IS LOAD-BEARING. The gate must judge the REPAIRED tag, not the raw one. Previously
        // validation ran here on the raw tag and could reject an OCR glyph-corruption
        // ("360.1.R8.569") as `invalid_tag_pattern`, while repairTag only ran later inside
        // assembleValidatedRow — so the row was repaired to 360.1.RB.569 and then discarded for a
        // defect it no longer had. Three real ground-truth components died this way per run.
        // Repair rules are unchanged (grammar-only): junk that cannot be made valid is still rejected.
        // Calls the SAME exported function the ordering test drives, rather than repeating the three
        // steps inline. A parallel copy here would let the pipeline's real order drift away from the
        // order the test pins — and the test would keep passing while production regressed.
        const { row, validation, repair } = repairValidateAssemble({
          result,
          page,
          ocrResults,
          blankMetrics,
          documentId,
          ids: { valId: makeId("val"), aiResultId: aiId, candidateId: resolveCandidateId(result.id) }
        });

        if (!validation.ok) {
          log("validation_rejection", "Validation flagged extraction result.", {
            resultId: result.id,
            rejectedReason: validation.rejectedReason,
            tagRepaired: repair.repaired,
            tagCorrection: repair.correction
          }, "warn");
        }

        validated.push(row);
      }
      return validated;
    };

    // The passes are independent, so run them concurrently: N runs cost N x the tokens
    // but roughly one run's wall-clock.
    const passes = (await Promise.all(
      Array.from({ length: runCount }, () => runValidationPass())
    )).filter(Boolean);
    if (!passes.length) continue; // every pass skipped (no API key, or provider refused)

    // A single run — the production default — behaves exactly as it did before the review
    // layer existed: no compile step, and the register's agreement columns stay NULL. That
    // is the honest value: no agreement was measured, which is not the same as zero.
    //
    // Multi-run compiles by candidateId FIRST and merges duplicates AFTER, so the spatial
    // duplicate merge sees ONE agreement-scored set instead of N stacked copies of the
    // same document. The order is load-bearing:
    //   N runs -> exact-key compile -> agreement -> spatial merge -> register.
    let reconciled = passes[0];
    let sweepRowsPerRun = null;
    if (runCount > 1) {
      const eligiblePasses = passes.map((rows) => rows.filter(isRegisterReviewItem));
      reconciled = compileEligibleReviewRuns(passes);
      sweepRowsPerRun = eligiblePasses.map((rows) => rows.length);
      log("review_compile", `Compiled ${passes.length} run(s) into ${reconciled.length} agreement-scored row(s).`, {
        pageNumber: page.pageNumber,
        rowsPerRun: sweepRowsPerRun,
        ...summarizeAgreement(reconciled)
      });

      // Persist the pseudo-labels BEFORE the spatial merge. The merge collapses rows by
      // geometry, which destroys the one-row-per-candidate mapping the label store is for.
      for (const row of reconciled) {
        if (!row.candidateId) continue; // untraceable echo: no stable key, cannot be a label
        insertCandidateAgreementLabel(db, {
          documentId,
          pageNumber: page.pageNumber,
          candidateId: row.candidateId,
          tag: row.tag,
          category: row.category,
          runsValidated: row.runsValidated,
          runsTotal: row.runsTotal,
          agreement: row.agreement,
          agreementLevel: row.agreementLevel,
          model
        });
      }
    }

    const merged = mergeDuplicateDetections(reconciled).map((item) => ({
      ...item,
      id: item.id || makeId("val")
    }));
    log("duplicate_merge", `Merged ${reconciled.length} validation result(s) into ${merged.length} review item(s).`, { pageNumber: page.pageNumber });

    // The banner's band counts are computed AFTER the spatial merge, from exactly the rows
    // that will appear in the register. Summarising the pre-merge set would have the banner
    // announce "69 unanimous" over a table showing 17 rows — a number the reviewer cannot
    // reconcile with anything in front of them.
    if (runCount > 1 && sweepRowsPerRun) {
      const lo = Math.min(...sweepRowsPerRun);
      const hi = Math.max(...sweepRowsPerRun);
      reviewSweeps.push({
        pageNumber: page.pageNumber,
        runsRequested: runCount,
        runsCompleted: passes.length,
        // Register-eligible rows per run, on byte-identical input. The spread between these
        // is the DOCUMENT's instability — a different thing from any single row's agreement.
        rowsPerRun: sweepRowsPerRun,
        rowCountSwing: lo > 0 ? Number((hi / lo).toFixed(1)) : null,
        ...summarizeAgreement(merged.filter(isRegisterReviewItem))
      });
    }

    for (const item of merged) {
      insertValidatedExtraction(db, item);
      finalRows.push(item);
    }
  }

  db.prepare("UPDATE documents SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run("processed", documentId);
  // Contradiction telemetry. These rows are the ones the old code silently destroyed: the model was
  // >=85% confident, read a well-formed tag, and self-rejected anyway. They are NOT dropped any more —
  // they are flagged for review — but the count is logged because a rising count is a prompt problem,
  // and the deferred fix (making rejectedReason an enum + prompt rewrite) needs this signal to be
  // evaluated against. See CHANGELOG 2026-07-14.
  const contradictions = finalRows.filter((row) => row.modelContradiction);
  if (contradictions.length > 0) {
    log("model_contradiction", `${contradictions.length} row(s): the model self-rejected while >=85% confident WITH a valid tag. Kept and flagged for review rather than dropped.`, {
      count: contradictions.length,
      totalRows: finalRows.length,
      sample: contradictions.slice(0, 5).map((row) => ({ tag: row.tag, confidence: row.confidence, note: row.modelRejectionNote }))
    }, "warn");
  }

  log("final_review_output", `Created ${finalRows.length} review item(s).`);
  return buildExtractionPayload({ db, document, rows: finalRows, renderedPages, reviewSweeps });
}

export function buildExtractionPayload({ db, document, rows, renderedPages, reviewSweeps = [] }) {
  const pageNumber = Number(renderedPages[0]?.pageNumber || 1);
  const overlays = getOverlays(db, document.id, pageNumber);
  const pageByNumber = new Map((renderedPages || []).map((page) => [Number(page.pageNumber), page]));
  const reviewRows = rows.filter(isRegisterReviewItem);
  // `review` is present ONLY when a multi-run sweep actually ran. Absent (not zeroed) for
  // a normal extraction, so the UI can distinguish "no agreement was measured" from
  // "agreement was measured and it was poor" — collapsing those two would be a lie.
  const review = reviewSweeps.length
    ? {
      runsRequested: reviewSweeps[0].runsRequested,
      runsCompleted: Math.min(...reviewSweeps.map((sweep) => sweep.runsCompleted)),
      pages: reviewSweeps,
      // Worst per-page swing carries the document-level warning: the register row count
      // varying by this factor across runs of IDENTICAL input is the instability that
      // multi-run review makes visible but does NOT fix.
      rowCountSwing: Math.max(...reviewSweeps.map((sweep) => sweep.rowCountSwing || 1)),
      high: reviewSweeps.reduce((sum, sweep) => sum + sweep.high, 0),
      medium: reviewSweeps.reduce((sum, sweep) => sum + sweep.medium, 0),
      low: reviewSweeps.reduce((sum, sweep) => sum + sweep.low, 0),
      unknown: reviewSweeps.reduce((sum, sweep) => sum + sweep.unknown, 0),
      // Total rows admitted only by union's any-hit recovery of minority survivors — the
      // collapse casualties a strict-majority strategy would have dropped from the register.
      recovered: reviewSweeps.reduce((sum, sweep) => sum + (sweep.recovered || 0), 0)
    }
    : null;

  return {
    documentId: document.id,
    pages: renderedPages.map((page) => ({
      id: page.id,
      pageNumber: page.pageNumber,
      imageWidth: page.imageWidth,
      imageHeight: page.imageHeight,
      dpi: page.dpi,
      rotation: page.rotation
    })),
    overlays,
    result: {
      // Lives inside `result` because that is the object Client stores wholesale.
      review,
      documentSummary: {
        documentTitle: document.name,
        drawingNumber: document.name.replace(/\.[^.]+$/, ""),
        pageNumber,
        overallConfidence: reviewRows.length ? Math.round(reviewRows.reduce((sum, row) => sum + normalizeConfidenceScore(row.confidence), 0) / reviewRows.length) : 0,
        notes: "OCR-first extraction. Review items are not auto-approved."
      },
      warnings: [],
      rows: reviewRows.map((row) => mapReviewItemToLegacyRow(row, pageByNumber.get(Number(row.pageNumber))))
    }
  };
}

export function mapReviewItemToLegacyRow(row, page) {
  const registerVocabulary = deriveRegisterVocabulary(row.tag);
  return {
    id: row.id,
    plant: "",
    process: "",
    pid: "",
    documentTitle: "",
    referenceEquipment: row.description || "",
    // Source type/subtype are the register's CODED controlled vocabulary (F/V/Vi/Vs +
    // "Valve, ball" ...), derived from the tag's function code — not our coarse LLM category.
    // An unrecognized or code-less tag (flanges, numeric tags) yields blank rather than a guess.
    // See registerVocabulary.js. progressiveNumber stays "" on purpose: it is a global multi-drawing
    // counter, not reproducible from a single document.
    sourceType: registerVocabulary.sourceType,
    progressiveNumber: "",
    sourceSubtype: registerVocabulary.sourceSubtype,
    tag: row.tag || "",
    dnMm: "",
    insulation: "",
    accessibility: "",
    streamPhase: "",
    streamCode: "",
    confidenceScore: normalizeConfidenceScore(row.confidence),
    confidenceBand: confidenceBand(row.confidence),
    sourcePage: Number(row.pageNumber || 1),
    evidenceText: row.evidenceText || "",
    // Surfaced, not hidden: if OCR read "360.1.RB.58620" and we show "360.1.RB.586", the
    // reviewer must be able to see that we changed it and what from. A silently rewritten
    // identifier is indistinguishable from a hallucinated one.
    tagRepaired: Boolean(row.tagRepaired),
    tagCorrection: row.tagCorrection || "",
    // The model's doubt, shown to the reviewer instead of silently deleting the row. `modelContradiction`
    // means the model was >=85% confident, read a valid tag, and rejected it anyway — the reviewer should
    // weigh the tag against the sentence, which is a judgement no threshold can make.
    modelRejectionNote: row.modelRejectionNote || "",
    modelContradiction: Boolean(row.modelContradiction),
    drawingRegion: "",
    boundingBox: page ? toPercentBox(row.bbox, page) : null,
    pagePixelBox: row.bbox,
    boundingBoxSource: row.rejectedReason ? "validated" : "ocr",
    category: row.category,
    // Agreement is null on any row not produced by a multi-run sweep. The UI renders
    // nothing at all in that case — never a "0/0" or a default badge, which would imply a
    // measurement that was never taken.
    candidateId: row.candidateId || "",
    runsValidated: row.runsValidated ?? null,
    runsTotal: row.runsTotal ?? null,
    agreement: row.agreement ?? null,
    agreementLevel: row.agreementLevel || "",
    // True when this row reached the register only because union admitted a minority survivor
    // (validated in <= N/2 runs). The reviewer sees "recovered, k/N" as a lower-confidence
    // signal — the row is NOT silently excluded the way strict majority-vote would exclude it.
    recoveredByUnion: Boolean(row.recoveredByUnion),
    rejectedReason: row.rejectedReason || "",
    methaneRelevance: row.methaneRelevance || "Unclear",
    methaneReasoning: row.methaneReasoning || "",
    uncertaintyReason: row.rejectedReason || (row.reviewStatus === "needs_attention" ? "Needs reviewer validation." : ""),
    validationStatus: row.reviewStatus || "pending_review",
    reviewerNotes: ""
  };
}

function toPercentBox(box, page) {
  if (!box || !page) return null;
  return {
    x: (Number(box.x || 0) / Number(page.imageWidth || 1)) * 100,
    y: (Number(box.y || 0) / Number(page.imageHeight || 1)) * 100,
    width: (Number(box.width || 0) / Number(page.imageWidth || 1)) * 100,
    height: (Number(box.height || 0) / Number(page.imageHeight || 1)) * 100
  };
}

function confidenceBand(confidence) {
  const score = normalizeConfidenceScore(confidence);
  if (score >= 85) return "High";
  if (score >= 65) return "Medium";
  return "Low";
}

/**
 * Compile N validation passes into one agreement-scored set — over REGISTER-ELIGIBLE rows
 * only. This is the single seam where multi-run agreement is decided, and getting it wrong
 * silently destroys the whole feature rather than breaking it loudly.
 *
 * WHY THE FILTER IS NOT OPTIONAL (this shipped as a bug once; see CHANGELOG 2026-07-12):
 * The model returns a result for very nearly every candidate on every run, so the raw set of
 * candidate ids it echoes back is near-identical run to run. Compiling over THAT makes every
 * row unanimous by construction — measured live: 69 of 69 rows at 3/3, zero disagreement, on
 * a document the K=8 sweep had shown to be highly unstable. The agreement column degenerates
 * into a wall of green badges that means nothing, shown to a reviewer as evidence of trust.
 *
 * The nondeterminism does NOT live in which candidates the model answers. It lives in WHICH
 * ROWS SURVIVE VALIDATION — the same candidate is kept in one run and rejected in the next.
 * So agreement must be measured over exactly the population the reviewer sees in the register,
 * which is also the population the K=8 sweep was calibrated on. With the filter, the same
 * three runs gave [8, 18, 29] rows and 6 genuine minority rows.
 *
 * Pinned by tests/reviewAgreement.test.js — if isRegisterReviewItem's definition is ever
 * widened to admit rejected rows, that test fails rather than the signal quietly rotting.
 *
 * @param {import("./stages/contracts.js").ValidatedRow[][]} passes One array per run.
 * @returns {import("./stages/contracts.js").ValidatedRow[]} Agreement-scored rows.
 */
export function compileEligibleReviewRuns(passes) {
  return compileReviewRuns((passes || []).map((rows) => (rows || []).filter(isRegisterReviewItem)));
}

export function repairValidateAssemble({ result, page, ocrResults = [], blankMetrics = null, documentId, ids = {} }) {
  const { result: repairedResult, repair } = repairResult(result);
  const validation = validateExtractionResult(repairedResult, page, { ocrResults, blankMetrics });
  const row = assembleValidatedRow({ aiResult: repairedResult, page, validation, documentId, tagRepair: repair, ids });
  return { row, validation, repair };
}

export function isRegisterReviewItem(row) {
  if (!row) return false;
  if (row.rejectedReason) return false;
  // Membership: is this a register row at all? Without this gate, note labels, title-block
  // fragments and drawing references were emitted as components (measured 2026-07-14: 9 of
  // 86 rows on the ground-truth document, all false positives). Status alone never asked.
  if (!isRegisterComponent(row)) return false;
  return row.reviewStatus === "pending_review" || row.reviewStatus === "approved" || row.reviewStatus === "corrected" || row.reviewStatus === "needs_attention";
}

export function resolveDocumentFullPath(appRoot, sampleDir, document) {
  return path.resolve(sampleDir, document.path || document.name);
}
