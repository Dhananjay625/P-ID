import { normalizeConfidenceScore } from "./confidence.js";
import { calculateBoxArea, calculateIoU, clampBoxToPage } from "./coordinates.js";

// Categories that legitimately carry descriptive text instead of an engineering
// tag. Every other category is "tag-bearing" and a blank tag is treated as junk.
const TAGLESS_CATEGORIES = ["annotation", "title_block"];

const TAG_PATTERNS = [
  /^[A-Z]{1,4}[-_/]?\d{1,5}[A-Z]?$/i,
  /^\d{1,4}(\.\d+)?\.[A-Z]{1,4}\.\d{1,5}[A-Z]?$/i,
  // Client dotted long-tag grammar. Structure: <numeric groups> . <LETTER code> .
  // <numeric segments> then optional train/dual suffixes (`.A`, `/B`, `.A/B`,
  // `/002`) and an optional size suffix (`.1"`). The mandatory `.[A-Z]{1,5}`
  // letter-code group is what keeps bare dimensions/numbers/dates out.
  // Widened (2026-07-11) from the previous `\d{3,8}` + digit-only-segment form,
  // which rejected ~52 real high-confidence tags such as
  // `007102.550.0.PB.001.A/B`, `007102.470.0.EE.001/002`, `007102.550.0.DC.001.1"`.
  /^\d{1,8}(?:\.\d{1,4})*\.[A-Z]{1,5}(?:\.\d{1,6}[A-Z]?)+(?:[./][A-Z0-9]{1,4})*"?$/i,
  /^\d{1,3}\s*(in|mm)?\s*[-_/]\s*[A-Z]{1,4}\s*[-_/]\s*\d{1,5}/i
];

export function validateExtractionResult(result, page, context = {}) {
  const reasons = [];
  const confidence = normalizeConfidenceScore(result?.confidence);
  if (!result || typeof result !== "object") reasons.push("invalid_schema");
  const bbox = result?.bbox;
  if (!bbox || typeof bbox !== "object") reasons.push("missing_bbox");
  const clamped = clampBoxToPage(bbox || {}, page);
  const area = calculateBoxArea(clamped);
  const pageArea = Number(page.imageWidth || 0) * Number(page.imageHeight || 0);

  if (area <= 0) reasons.push("zero_area_bbox");
  if (area > pageArea * 0.12) reasons.push("huge_bbox");
  if (area > 0 && area < Math.max(16, pageArea * 0.000002)) reasons.push("tiny_bbox");
  if (!isInsidePage(bbox || {}, page)) reasons.push("bbox_outside_page_bounds");

  const metrics = context.blankMetrics;
  if (metrics) {
    if (metrics.nonWhitePixelPercentage < 0.8 && metrics.edgeDensity < 0.15) reasons.push("mostly_blank_crop");
    if (metrics.contrast < 8 && metrics.nonWhitePixelPercentage < 1.6) reasons.push("low_contrast_blank_crop");
  }

  const hasEvidence = hasOcrEvidence(result, context.ocrResults || []);
  if (!hasEvidence && confidence < 92) reasons.push("missing_ocr_evidence");

  const category = String(result?.category || "unknown");
  const tag = String(result?.tag || "").trim();
  const isTagBearing = !TAGLESS_CATEGORIES.includes(category);
  // Empty-tag gate: a tag-bearing row (instrument/valve/equipment/pipeline/unknown)
  // with no tag is a detector echo, not a register row. Previously these passed
  // every gate because the `tag &&` guard below short-circuited on an empty tag.
  if (isTagBearing && !tag) reasons.push("empty_tag");
  if (tag && !isAllowedTag(tag) && !["annotation", "title_block", "unknown"].includes(category)) {
    reasons.push("invalid_tag_pattern");
  }
  if (confidence < 65) reasons.push("low_confidence");

  return {
    ok: reasons.length === 0,
    bbox: clamped,
    reviewStatus: reasons.length === 0 && confidence >= 85 ? "pending_review" : "needs_attention",
    rejectedReason: reasons.join(", ")
  };
}

export function validateCandidateSchema(value) {
  const allowed = new Set(["equipment", "instrument", "valve", "pipeline", "annotation", "title_block", "unknown"]);
  const required = ["id", "documentId", "pageNumber", "category", "tag", "description", "bbox", "evidenceText", "confidence", "reasoningShort", "needsReview", "rejectedReason"];
  if (!value || typeof value !== "object") return { ok: false, reason: "Response item is not an object." };
  for (const key of required) {
    if (!(key in value)) return { ok: false, reason: `Missing required field: ${key}` };
  }
  if (!allowed.has(String(value.category))) return { ok: false, reason: `Invalid category: ${value.category}` };
  if (typeof value.bbox !== "object" || value.bbox === null) return { ok: false, reason: "bbox must be an object." };
  for (const key of ["x", "y", "width", "height"]) {
    if (!Number.isFinite(Number(value.bbox[key]))) return { ok: false, reason: `bbox.${key} must be numeric.` };
  }
  if (!Number.isFinite(Number(value.confidence))) return { ok: false, reason: "confidence must be numeric." };
  if (typeof value.needsReview !== "boolean") return { ok: false, reason: "needsReview must be boolean." };
  return { ok: true, reason: "" };
}

export function hasOcrEvidence(result, ocrResults) {
  const evidence = compact(`${result?.evidenceText || ""} ${result?.tag || ""}`);
  if (!evidence) return false;
  return ocrResults.some((ocr) => {
    const text = compact(`${ocr.cleanedText || ""} ${ocr.rawText || ""}`);
    if (!text) return false;
    if (evidence.includes(text) || text.includes(evidence)) return true;
    return calculateIoU(result.bbox, ocr.bbox) > 0.05 && sharedTokenCount(result.evidenceText || result.tag || "", ocr.cleanedText || ocr.rawText || "") > 0;
  });
}

// Detects OCR fragments where two adjacent tags have been run together into one string.
//
// This is a STRUCTURAL check, deliberately NOT a narrower regex. Tightening TAG_PATTERNS again
// would throw away the ~52 real high-confidence Client tags the widening was introduced to recover
// (train suffixes `.A/B`, slash-duals `/002`, size suffixes `.1"`) — the single cleanest recall
// win found so far. The run-together class is a different defect and needs a different test.
//
// A REJECTED FIRST ATTEMPT, recorded so it is not tried again: "a real tag has exactly one
// letter-code group, so two `.XX.` groups means two tags". That is WRONG and would have thrown
// away real tags — `007102.190.0.PM.009.450(18).DNV.P` is a genuine Client line number where
// `.DNV.` is a PIPE-SPEC code, not a second tag. It only looked safe because the other spec
// codes in the sample (`.AS1.`, `.FD1.`) happen to contain a digit.
//
// The two signals that actually separate the junk (verified against all 338 stored tags):
//
//   1. SELF-REPETITION — a run-together tag repeats its own stem; a real tag never does.
//        420.0.RB.013420.0.RB.014            -> "420.0.RB.0" appears twice.        JUNK
//        420.0.RB.002420.0.RB.011420.0.RB.012 -> same stem three times.            JUNK
//        007102.550.0.PB.001.A/B             -> no repeated stem.                  REAL
//
//   2. OVER-LONG DIGIT RUN — concatenation fuses two numeric segments into one impossibly
//      long run. Real Client segments are at most 6 digits (`007102`).
//        230.0.RB.252007102.150.0.PM.001...  -> "252007102" = 9 digits.            JUNK
//        007102.230.0.VF.012.1506.AS1.N      -> longest run 6.                     REAL
const MAX_ENI_DIGIT_RUN = 6;

// A SECOND REJECTED ATTEMPT, also recorded so it is not retried: "reject any 6-character
// substring that occurs twice". Too blunt — short repeats occur in real tags by coincidence.
// `007102.150.0.PM.002.1506` is a genuine tag, and "02.150" appears in it twice purely by
// chance (0071|02.150| and 0|02.150|6). That rule rejected it, and the existing suite caught it.
//
// The real run-together signature is structural, not coincidental: the SAME letter-code group
// appears more than once, because one tag stem has been stamped twice.
//   420.0.RB.013420.0.RB.014     -> ".RB." twice.                JUNK
//   007102.190.0.PM.009...DNV.P  -> ".PM." and ".DNV." differ.   REAL (DNV is a pipe-spec code)
//   007102.150.0.PM.002.1506     -> ".PM." once.                 REAL
function hasRepeatedLetterCode(value) {
  const codes = (value.match(/\.[A-Z]{1,5}\./gi) || []).map((code) => code.toUpperCase());
  return new Set(codes).size !== codes.length;
}

function hasRunTogetherStructure(value) {
  // Concatenation also fuses two numeric segments into one impossibly long run. Real Client
  // segments are at most 6 digits (`007102`); "230.0.RB.252007102..." yields "252007102" = 9.
  const longestDigitRun = (value.match(/\d+/g) || []).reduce((max, run) => Math.max(max, run.length), 0);
  if (longestDigitRun > MAX_ENI_DIGIT_RUN) return true;
  return hasRepeatedLetterCode(value);
}

export function isAllowedTag(tag) {
  const value = String(tag || "")
    .trim()
    .replace(/^[([{<\s]+/, "")
    .replace(/[)\]}>.,;:\s]+$/, "");
  if (!value) return false;
  if (hasRunTogetherStructure(value)) return false;
  return TAG_PATTERNS.some((pattern) => pattern.test(value));
}

function isInsidePage(box, page) {
  const x = Number(box.x);
  const y = Number(box.y);
  const width = Number(box.width);
  const height = Number(box.height);
  return [x, y, width, height].every(Number.isFinite) &&
    x >= 0 &&
    y >= 0 &&
    width > 0 &&
    height > 0 &&
    x + width <= Number(page.imageWidth || 0) &&
    y + height <= Number(page.imageHeight || 0);
}

function compact(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function sharedTokenCount(left, right) {
  const tokens = new Set(String(left || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  return (String(right || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((token) => tokens.has(token)).length;
}
