// Region classification for P&ID pages.
//
// Dense drawings carry large text blocks that are NOT part of the process
// diagram: the notes list, the title block, and the revision table. The
// OpenCV Hough-circle detector fires heavily inside those blocks (on letters,
// revision stamps, approval marks, the numerals of a numbered notes list),
// producing "symbol" candidates that are never real instruments. The diagnosis
// on 2026-07-11 traced most false positives on the dense Client drawings to
// exactly these circles.
//
// This module identifies those non-drawing regions from OCR *content* (not a
// fixed page fraction, which varies by sheet size/orientation) so that symbol
// candidates whose centre lands inside a region can be suppressed BEFORE they
// ever reach the LLM/confidence gate — rather than relying on the confidence
// threshold to clean them up after the fact.
//
// Contract:
//   classifyPageRegions(ocrResults, page) -> { suppressionZones: Zone[] }
//   Zone = { type: "notes" | "title_block", bbox: { x, y, width, height } }
//   pointInZones({ x, y }, zones) -> boolean
//
// Deterministic and dependency-free; unit-testable with fixture OCR arrays.

const NOTE_MARKER = /^(?:notes?\b|\d{1,2}\s*[.)]|deleted\b)/i;
const NOTE_KEYWORD = /\b(?:notes?|deleted|refer to|shall be|to be)\b/i;
const TITLE_KEYWORD = /\b(?:drawing|drawn|rev\b|revision|date|scale|checked|approved|drafted|description|eng\b|lead\b|appd\b|sheet|title|facility|kent|issued for|as built|hazop)\b/i;

const MIN_NOTES_ITEMS = 4;
const MIN_TITLE_ITEMS = 3;
const ZONE_PADDING = 10;

export function classifyPageRegions(ocrResults, page) {
  const width = Number(page?.imageWidth || 0);
  const height = Number(page?.imageHeight || 0);
  if (!width || !height) return { suppressionZones: [] };

  const items = normalize(ocrResults);
  const zones = [];

  // Notes region — a cluster of note markers/keywords in the lower band of the
  // sheet (notes lists live below the drawing on Client/Kent title layouts).
  const notesItems = items.filter((item) =>
    centerY(item.bbox) > height * 0.5 &&
    (NOTE_MARKER.test(item.text) || NOTE_KEYWORD.test(item.text))
  );
  if (notesItems.length >= MIN_NOTES_ITEMS) {
    zones.push({ type: "notes", bbox: padBox(unionBox(notesItems.map((i) => i.bbox)), page, ZONE_PADDING) });
  }

  // Title/revision region — drawing-metadata + revision-table keywords in the
  // bottom band. This also covers the revision table and approval stamps that
  // sit alongside the title block.
  const titleItems = items.filter((item) =>
    centerY(item.bbox) > height * 0.6 &&
    TITLE_KEYWORD.test(item.text)
  );
  if (titleItems.length >= MIN_TITLE_ITEMS) {
    zones.push({ type: "title_block", bbox: padBox(unionBox(titleItems.map((i) => i.bbox)), page, ZONE_PADDING) });
  }

  return { suppressionZones: zones.filter((zone) => zone.bbox.width > 0 && zone.bbox.height > 0) };
}

export function pointInZones(point, zones) {
  const x = Number(point?.x);
  const y = Number(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return (zones || []).some((zone) => {
    const b = zone.bbox;
    return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
  });
}

function normalize(ocrResults) {
  return (ocrResults || [])
    .map((ocr) => ({
      text: String(ocr.cleanedText || ocr.text || ocr.rawText || "").trim(),
      bbox: {
        x: Number(ocr?.bbox?.x || 0),
        y: Number(ocr?.bbox?.y || 0),
        width: Number(ocr?.bbox?.width || 0),
        height: Number(ocr?.bbox?.height || 0)
      }
    }))
    .filter((item) => item.text && item.bbox.width > 0 && item.bbox.height > 0);
}

function centerY(box) {
  return Number(box.y || 0) + Number(box.height || 0) / 2;
}

function unionBox(boxes) {
  const valid = (boxes || []).filter((box) => box.width > 0 && box.height > 0);
  if (valid.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...valid.map((box) => box.x));
  const top = Math.min(...valid.map((box) => box.y));
  const right = Math.max(...valid.map((box) => box.x + box.width));
  const bottom = Math.max(...valid.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function padBox(box, page, padding) {
  const x = Math.max(0, box.x - padding);
  const y = Math.max(0, box.y - padding);
  const right = Math.min(Number(page.imageWidth), box.x + box.width + padding);
  const bottom = Math.min(Number(page.imageHeight), box.y + box.height + padding);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}
