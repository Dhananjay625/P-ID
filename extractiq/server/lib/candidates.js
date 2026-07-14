import { normalizeConfidenceScore } from "./confidence.js";
import { classifyPageRegions, pointInZones } from "./regionClassification.js";
import { isAllowedTag } from "./validation.js";

const LINE_PATTERN = /\b\d{1,3}\s*(?:in|mm)?\s*[-/]\s*[A-Z]{1,4}\s*[-/]\s*\d{1,5}\b/i;
const INSTRUMENT_PATTERN = /\b(?:PI|TI|FI|LI|PT|TT|FT|LT|XV|HV|LV|FV|PV)[-/]?\d{2,5}[A-Z]?\b/i;
const EQUIPMENT_PATTERN = /\b(?:P|V|T|E|TK|HX|C|K|F)-?\d{2,5}[A-Z]?\b/i;
const LONG_DOTTED_TAG_PATTERN = /\b\d{3,8}(?:\.\d{1,4})*\.[A-Z]{1,5}(?:\.\d{1,6}[A-Z]?){1,5}\b/i;
const MAX_CANDIDATES = 220;

export function generateCandidates(ocrResults, options = {}) {
  const page = options.page || inferPage(ocrResults);
  const normalizedOcr = normalizeOcrResults(ocrResults);
  const candidates = [
    ...singleOcrCandidates(normalizedOcr),
    ...groupedLineCandidates(normalizedOcr, page),
    ...stackedTagCandidates(normalizedOcr, page),
    ...pageRegionCandidates(normalizedOcr, page),
    ...symbolCandidates(options.symbolDetections || [], normalizedOcr, page)
  ];
  return rankCandidates(dedupeCandidates(candidates)).slice(0, MAX_CANDIDATES);
}

function singleOcrCandidates(ocrResults) {
  return ocrResults.flatMap((ocr, index) => {
    const text = ocr.text;
    const cleanedText = cleanText(text);
    const candidateType = classifyCandidate(cleanedText);
    if (!isReviewCandidate(cleanedText, candidateType)) return [];
    return [buildCandidate({
      id: `cand-${ocr.id || `${ocr.documentId}-${index + 1}`}`,
      documentId: ocr.documentId,
      pageNumber: ocr.pageNumber,
      sourceTileId: ocr.sourceTileId,
      text,
      cleanedText,
      bbox: ocr.bbox,
      confidence: normalizeConfidenceScore(ocr.confidence),
      candidateType,
      nearbyText: nearbyText(ocr, ocrResults),
      sourceKind: "single_ocr_box",
      evidenceStrategy: "Validate the exact OCR box first, then use nearbyText to confirm the item type."
    })];
  });
}

export function classifyCandidate(text) {
  const value = cleanTagText(text);
  if (!value) return "unknown_text";
  if (LONG_DOTTED_TAG_PATTERN.test(value)) return "line_number";
  if (LINE_PATTERN.test(value)) return "line_number";
  if (INSTRUMENT_PATTERN.test(value)) return "instrument_label";
  if (EQUIPMENT_PATTERN.test(value)) return "equipment_label";
  if (/\b(?:drawing|rev|date|title|sheet|scale|checked|approved)\b/i.test(value)) return "title_block_field";
  if (/^(?:v|hv|xv|fv|lv|pv)[-/]?\d{2,5}[A-Z]?$/i.test(value)) return "valve_label";
  if (isAllowedTag(value)) return "tag_text";
  return "unknown_text";
}

export function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").replace(/[|]+/g, "I").trim();
}

function cleanTagText(text) {
  return cleanText(text)
    .replace(/^[([{<\s]+/, "")
    .replace(/[)\]}>.,;:\s]+$/, "");
}

function isReviewCandidate(text, candidateType) {
  const value = cleanTagText(text);
  if (!value || value.length < 2) return false;
  if (candidateType === "unknown_text" || candidateType === "title_block_field") return false;
  if (/^\d+(?:\.\d+)?$/.test(value)) return false;
  if (/^[A-Z]$/i.test(value)) return false;
  if (/^(?:ESD|HYD|SP|NO|NC|MIN|MAX|API|ANSI|FD|H)$/i.test(value)) return false;
  if (isWeakShortCode(value, candidateType)) return false;
  if (candidateType === "valve_label" && /\s/.test(value)) return false;
  if (/^NOTE\s*\d*$/i.test(value)) return false;
  if (/^\d{1,2}[-:]\d{1,2}$/.test(value)) return false;
  return true;
}

function groupedLineCandidates(ocrResults, page) {
  const candidates = [];
  const lineGroups = buildLineGroups(ocrResults);
  let groupIndex = 0;
  for (const line of lineGroups) {
    const segments = splitLineOnLargeGaps(line);
    for (const segment of segments) {
      if (segment.length < 2 || segment.length > 10) continue;
      const text = segment.map((item) => item.text).join(" ");
      const compacted = compactGroupedTag(segment);
      const cleanedText = isAllowedTag(compacted) ? compacted : cleanText(text);
      const candidateType = isAllowedTag(compacted) ? "ocr_grouped_tag" : classifyCandidate(cleanedText);
      if (isWeakShortCode(cleanedText, candidateType)) continue;
      if (candidateType !== "ocr_grouped_tag" && /\bNOTE\s*\d+/i.test(text)) continue;
      if (!isReviewCandidate(cleanedText, candidateType) && candidateType !== "ocr_grouped_tag") continue;
      const bbox = expandBox(unionBox(segment.map((item) => item.bbox)), page, 8);
      candidates.push(buildCandidate({
        id: `cand-line-${segment[0].documentId}-${segment[0].pageNumber}-${groupIndex += 1}`,
        documentId: segment[0].documentId,
        pageNumber: segment[0].pageNumber,
        sourceTileId: segment[0].sourceTileId || "ocr-line-group",
        text,
        cleanedText,
        bbox,
        confidence: averageConfidence(segment),
        candidateType,
        nearbyText: nearbyText({ id: `line-${groupIndex}`, pageNumber: segment[0].pageNumber, bbox }, ocrResults),
        sourceKind: "grouped_ocr_line",
        evidenceStrategy: "OCR text was split across neighboring boxes. Validate the combined candidate and keep the bbox around the grouped text."
      }));
    }
  }
  return candidates;
}

function stackedTagCandidates(ocrResults, page) {
  const candidates = [];
  let stackIndex = 0;
  for (const seed of ocrResults) {
    const neighbors = ocrResults
      .filter((item) => item.id !== seed.id && item.pageNumber === seed.pageNumber)
      .filter((item) => {
        const dx = Math.abs(centerX(item.bbox) - centerX(seed.bbox));
        const dy = Math.abs(centerY(item.bbox) - centerY(seed.bbox));
        return dx <= 90 && dy <= 95;
      })
      .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x)
      .slice(0, 4);
    if (neighbors.length < 1) continue;
    const stack = [seed, ...neighbors].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
    if (stack.some((item) => /\bNOTE\b/i.test(item.text))) continue;
    const compacted = compactGroupedTag(stack);
    if (!isAllowedTag(compacted)) continue;
    if (!compacted.includes(".") && !INSTRUMENT_PATTERN.test(compacted) && !EQUIPMENT_PATTERN.test(compacted)) continue;
    const bbox = expandBox(unionBox(stack.map((item) => item.bbox)), page, 8);
    candidates.push(buildCandidate({
      id: `cand-stack-${seed.documentId}-${seed.pageNumber}-${stackIndex += 1}`,
      documentId: seed.documentId,
      pageNumber: seed.pageNumber,
      sourceTileId: seed.sourceTileId || "ocr-stack-group",
      text: stack.map((item) => item.text).join(" / "),
      cleanedText: compacted,
      bbox,
      confidence: averageConfidence(stack),
      candidateType: "ocr_stacked_tag",
      nearbyText: nearbyText({ id: `stack-${stackIndex}`, pageNumber: seed.pageNumber, bbox }, ocrResults),
      sourceKind: "stacked_ocr_group",
      evidenceStrategy: "OCR fragments appear vertically or tightly clustered; validate whether they form one P&ID tag."
    }));
  }
  return candidates;
}

function pageRegionCandidates(ocrResults, page) {
  if (!page?.imageWidth || !page?.imageHeight) return [];
  const regions = [];
  const notesItems = ocrResults.filter((item) =>
    item.bbox.x < page.imageWidth * 0.42 &&
    item.bbox.y > page.imageHeight * 0.55 &&
    /\b(?:notes?|note\s*\d+|deleted|supported|installed|operator|pressure|valve)\b/i.test(item.text)
  );
  if (notesItems.length >= 4) {
    regions.push(makeRegionCandidate("notes", "notes_region", notesItems, page, "Notes and operating annotations region. Extract only notes that affect register interpretation."));
  }

  const titleItems = ocrResults.filter((item) =>
    item.bbox.x > page.imageWidth * 0.48 &&
    item.bbox.y > page.imageHeight * 0.72 &&
    /\b(?:drawing|title|rev|date|scale|checked|approved|facility|production|wellhead|pid|p&id|description)\b/i.test(item.text)
  );
  if (titleItems.length >= 3) {
    regions.push(makeRegionCandidate("title", "title_block_region", titleItems, page, "Title block/revision region. Extract drawing metadata only when text is readable."));
  }

  return regions.filter(Boolean);
}

function symbolCandidates(symbolDetections, ocrResults, page) {
  const candidates = [];
  let index = 0;
  // Suppress circles detected inside non-drawing regions (notes/title/revision
  // blocks). These are the dominant source of tagless "symbol" false positives;
  // dropping them here means they never reach the LLM or the confidence gate.
  const { suppressionZones } = classifyPageRegions(ocrResults, page);
  for (const symbol of symbolDetections) {
    const bbox = expandBox(symbol.bbox, page, 14);
    const center = { x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 };
    if (pointInZones(center, suppressionZones)) continue;
    const nearby = nearbyOcrItems({ bbox, pageNumber: symbol.pageNumber || page?.pageNumber || 1 }, ocrResults, 8);
    if (nearby.length === 0) continue;
    const nearbyTextValue = nearby.map((item) => item.text).join(" | ");
    const symbolDocumentId = symbol.documentId || page?.documentId || nearby[0]?.documentId || "";
    candidates.push(buildCandidate({
      id: `cand-symbol-${symbolDocumentId}-${symbol.type || "shape"}-${index += 1}`,
      documentId: symbolDocumentId,
      pageNumber: Number(symbol.pageNumber || page?.pageNumber || nearby[0]?.pageNumber || 1),
      sourceTileId: symbol.sourceTileId || "page-symbol-detection",
      text: symbol.type || "detected symbol",
      cleanedText: symbol.type || "detected symbol",
      bbox,
      confidence: normalizeConfidenceScore(symbol.confidence || 55),
      candidateType: `symbol_${symbol.type || "unknown"}`,
      nearbyText: nearbyTextValue,
      sourceKind: "computer_vision_symbol",
      evidenceStrategy: "A visual symbol was detected near OCR text. Validate only if nearby OCR supports a tag, category, or useful register row."
    }));
  }
  return candidates;
}

function makeRegionCandidate(key, candidateType, items, page, evidenceStrategy) {
  const bbox = expandBox(unionBox(items.map((item) => item.bbox)), page, 14);
  const text = items.slice(0, 18).map((item) => item.text).join(" | ");
  if (!text) return null;
  const regionDocumentId = page.documentId || items[0]?.documentId || "";
  return buildCandidate({
    id: `cand-region-${regionDocumentId}-${page.pageNumber}-${key}`,
    documentId: regionDocumentId,
    pageNumber: page.pageNumber || items[0]?.pageNumber || 1,
    sourceTileId: "page-region",
    text,
    cleanedText: cleanText(text),
    bbox,
    confidence: averageConfidence(items),
    candidateType,
    nearbyText: text,
    sourceKind: "page_region",
    evidenceStrategy
  });
}

function buildCandidate(candidate) {
  return {
    ...candidate,
    confidence: normalizeConfidenceScore(candidate.confidence),
    nearbyText: compactWhitespace(candidate.nearbyText || ""),
    sourceKind: candidate.sourceKind || "ocr",
    evidenceStrategy: candidate.evidenceStrategy || ""
  };
}

function normalizeOcrResults(ocrResults) {
  return (ocrResults || [])
    .map((ocr, index) => ({
      ...ocr,
      id: ocr.id || `ocr-${index + 1}`,
      text: cleanText(ocr.cleanedText || ocr.rawText || ""),
      bbox: normalizeBbox(ocr.bbox),
      confidence: normalizeConfidenceScore(ocr.confidence)
    }))
    .filter((ocr) => ocr.text && ocr.bbox.width > 0 && ocr.bbox.height > 0);
}

function buildLineGroups(ocrResults) {
  const groups = [];
  const sorted = [...ocrResults].sort((a, b) => a.pageNumber - b.pageNumber || centerY(a.bbox) - centerY(b.bbox) || a.bbox.x - b.bbox.x);
  for (const item of sorted) {
    const line = groups.find((group) =>
      group.pageNumber === item.pageNumber &&
      Math.abs(group.cy - centerY(item.bbox)) <= Math.max(14, Math.min(26, item.bbox.height * 1.2))
    );
    if (!line) {
      groups.push({ pageNumber: item.pageNumber, cy: centerY(item.bbox), items: [item] });
    } else {
      line.items.push(item);
      line.cy = line.items.reduce((sum, row) => sum + centerY(row.bbox), 0) / line.items.length;
    }
  }
  return groups.map((group) => group.items.sort((a, b) => a.bbox.x - b.bbox.x));
}

function splitLineOnLargeGaps(line) {
  const segments = [];
  let current = [];
  for (const item of line) {
    const previous = current[current.length - 1];
    const gap = previous ? item.bbox.x - (previous.bbox.x + previous.bbox.width) : 0;
    if (previous && gap > Math.max(90, Math.min(220, previous.bbox.height * 12))) {
      if (current.length) segments.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length) segments.push(current);
  return segments;
}

function compactGroupedTag(items) {
  const rawTokens = items
    .map((item) => cleanTagText(item.text))
    .filter(Boolean)
    .filter((token) => !/^(?:NOTE|NO|NC|MIN|MAX)$/i.test(token));
  const allowedTokens = rawTokens.filter((token) => isAllowedTag(token) && !isWeakShortCode(token, classifyCandidate(token)));
  if (allowedTokens.length > 0) {
    return allowedTokens.sort((a, b) => b.length - a.length)[0];
  }
  const tokens = rawTokens.filter((token, index) => normalizeTextKey(token) !== normalizeTextKey(rawTokens[index - 1]));
  const dotted = tokens.join(".").replace(/\.+/g, ".");
  const joined = tokens.join("");
  if (isAllowedTag(dotted)) return dotted;
  if (isAllowedTag(joined)) return joined;
  return dotted;
}

function dedupeCandidates(candidates) {
  const result = [];
  for (const candidate of candidates) {
    const normalizedText = normalizeTextKey(candidate.cleanedText || candidate.text);
    const duplicate = result.find((existing) =>
      normalizeTextKey(existing.cleanedText || existing.text) === normalizedText &&
      candidate.pageNumber === existing.pageNumber &&
      boxOverlapRatio(candidate.bbox, existing.bbox) > 0.55
    );
    if (!duplicate) {
      result.push(candidate);
    } else if (candidateScore(candidate) > candidateScore(duplicate)) {
      Object.assign(duplicate, candidate);
    }
  }
  return result;
}

function rankCandidates(candidates) {
  return [...candidates].sort((a, b) => candidateScore(b) - candidateScore(a));
}

function candidateScore(candidate) {
  const type = String(candidate.candidateType || "");
  let score = normalizeConfidenceScore(candidate.confidence);
  if (/grouped|stacked/.test(type)) score += 28;
  if (/line_number|tag_text|instrument|equipment|valve/.test(type)) score += 24;
  if (/symbol/.test(type)) score += 10;
  if (/title_block|notes_region/.test(type)) score -= 12;
  if (String(candidate.nearbyText || "").length > 20) score += 8;
  return score;
}

function nearbyText(target, all) {
  return nearbyOcrItems(target, all, 5).map((item) => item.text).join(" | ");
}

function nearbyOcrItems(target, all, limit) {
  const cx = target.bbox.x + target.bbox.width / 2;
  const cy = target.bbox.y + target.bbox.height / 2;
  return (all || [])
    .filter((item) => item.id !== target.id && Number(item.pageNumber) === Number(target.pageNumber))
    .map((item) => ({
      ...item,
      text: item.text || item.cleanedText || item.rawText,
      distance: Math.hypot(cx - (item.bbox.x + item.bbox.width / 2), cy - (item.bbox.y + item.bbox.height / 2))
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}

function unionBox(boxes) {
  const valid = boxes.map(normalizeBbox).filter((box) => box.width > 0 && box.height > 0);
  if (valid.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...valid.map((box) => box.x));
  const top = Math.min(...valid.map((box) => box.y));
  const right = Math.max(...valid.map((box) => box.x + box.width));
  const bottom = Math.max(...valid.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function expandBox(box, page, padding = 0) {
  const safe = normalizeBbox(box);
  const expanded = {
    x: safe.x - padding,
    y: safe.y - padding,
    width: safe.width + padding * 2,
    height: safe.height + padding * 2
  };
  if (!page?.imageWidth || !page?.imageHeight) return expanded;
  const x = Math.max(0, expanded.x);
  const y = Math.max(0, expanded.y);
  const right = Math.min(Number(page.imageWidth), expanded.x + expanded.width);
  const bottom = Math.min(Number(page.imageHeight), expanded.y + expanded.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function normalizeBbox(box) {
  return {
    x: Number(box?.x || 0),
    y: Number(box?.y || 0),
    width: Number(box?.width || 0),
    height: Number(box?.height || 0)
  };
}

function averageConfidence(items) {
  const values = items.map((item) => normalizeConfidenceScore(item.confidence)).filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 60;
}

function centerX(box) {
  return Number(box.x || 0) + Number(box.width || 0) / 2;
}

function centerY(box) {
  return Number(box.y || 0) + Number(box.height || 0) / 2;
}

function boxOverlapRatio(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const smaller = Math.min(Math.max(1, a.width * a.height), Math.max(1, b.width * b.height));
  return intersection / smaller;
}

function normalizeTextKey(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isWeakShortCode(value, candidateType = "") {
  const text = cleanTagText(value);
  if (!text) return true;
  if (INSTRUMENT_PATTERN.test(text) || EQUIPMENT_PATTERN.test(text) || LINE_PATTERN.test(text) || LONG_DOTTED_TAG_PATTERN.test(text)) return false;
  if (/^(?:v|hv|xv|fv|lv|pv)[-/]?\d{2,5}[A-Z]?$/i.test(text)) return false;
  if (/^[A-Z]{1,3}\d{1,2}[A-Z]?$/i.test(text)) return true;
  if (/^[A-Z]{2,4}\d?$/i.test(text) && candidateType === "tag_text") return true;
  return false;
}

function compactWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function inferPage(ocrResults) {
  const maxRight = Math.max(1, ...(ocrResults || []).map((item) => Number(item.bbox?.x || 0) + Number(item.bbox?.width || 0)));
  const maxBottom = Math.max(1, ...(ocrResults || []).map((item) => Number(item.bbox?.y || 0) + Number(item.bbox?.height || 0)));
  return {
    documentId: ocrResults?.[0]?.documentId || "",
    pageNumber: ocrResults?.[0]?.pageNumber || 1,
    imageWidth: maxRight,
    imageHeight: maxBottom
  };
}
