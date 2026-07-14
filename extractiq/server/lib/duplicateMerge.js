import { calculateIoU } from "./coordinates.js";

export function mergeDuplicateDetections(detections, { iouThreshold = 0.45 } = {}) {
  const merged = [];
  for (const detection of detections) {
    const matchIndex = merged.findIndex((item) => isDuplicate(item, detection, iouThreshold));
    if (matchIndex === -1) {
      merged.push({
        ...detection,
        sourceTileIds: uniqueIds([...(detection.sourceTileIds || []), detection.sourceTileId])
      });
      continue;
    }
    const current = merged[matchIndex];
    const winner = Number(detection.confidence || 0) > Number(current.confidence || 0) ? detection : current;
    merged[matchIndex] = {
      ...current,
      ...winner,
      sourceTileIds: uniqueIds([
        ...(current.sourceTileIds || []),
        ...(detection.sourceTileIds || []),
        current.sourceTileId,
        detection.sourceTileId
      ])
    };
  }
  return merged;
}

// Minimum intersection (relative to the SMALLER box) for two same-tag detections to count as
// the same physical element.
//
// Derived from the real duplicate pairs in the register, not chosen for tidiness
// (CHANGELOG 2026-07-12; reproduce with `node scripts/duplicatePairAudit.mjs`):
//
//   50.0.AB.037     [annotation]  394x51 text strip  vs  245x144 block  -> containment 0.401
//   007102.230...VF [valve]       293x114            vs  256x174        -> containment 0.268
//
// Both are ONE element detected twice with different box SHAPES — a wide OCR text-label strip
// and a squarer symbol/annotation box. IoU tops out at 0.13-0.17 for them, so it can never
// reach the 0.45 floor. The previous 0.5 CONTAINMENT floor was also too high to catch either:
// it was added specifically to fix this class and never fired on a single real pair. Both
// defects stayed invisible because the harness scorer used a different definition of
// "duplicate" entirely (no geometry at all), so the metric could not see the miss.
//
// The discriminator is OVERLAP, not the amount of it. In a P&ID a tag is a unique element
// identifier, so the same tag+category in boxes that INTERSECT is one element seen twice. The
// single case that must never merge — a line label legitimately repeated along a pipe run —
// has containment exactly 0.0, because those boxes do not intersect at all. A low floor is
// therefore safe: it separates "overlapping" from "disjoint", which is the real distinction,
// instead of trying to tune a magnitude. The floor is above 0 only so boxes that graze by a
// pixel do not collapse.
const MIN_SAME_TAG_CONTAINMENT = 0.15;

// Exported so the precision harness scores duplicates with THIS definition rather than its
// own. The two used to disagree — the code required spatial overlap, the scorer counted any
// repeated tag with no geometry — which meant duplicate FPs were overcounted and a real merge
// bug was masked. One definition, one source of truth (DEBUG_MAP row 4).
export function isDuplicateDetection(left, right, iouThreshold = 0.45) {
  return isDuplicate(left, right, iouThreshold);
}

function isDuplicate(left, right, iouThreshold) {
  if (Number(left.pageNumber) !== Number(right.pageNumber)) return false;
  if (normalize(left.category) !== normalize(right.category)) return false;
  const iou = calculateIoU(left.bbox, right.bbox);
  const sameTag = normalize(left.tag) && normalize(left.tag) === normalize(right.tag);
  if (sameTag) {
    return iou >= iouThreshold || containmentRatio(left.bbox, right.bbox) >= MIN_SAME_TAG_CONTAINMENT;
  }
  const sameText = normalize(left.text || left.evidenceText) && similarity(normalize(left.text || left.evidenceText), normalize(right.text || right.evidenceText)) >= 0.88;
  return Boolean(sameText && iou >= iouThreshold);
}

// Intersection area relative to the SMALLER box. Unlike IoU this stays high when
// a small box sits inside a much larger one (text-box vs symbol-box duplicates).
function containmentRatio(a, b) {
  const left = Math.max(Number(a?.x || 0), Number(b?.x || 0));
  const top = Math.max(Number(a?.y || 0), Number(b?.y || 0));
  const right = Math.min(Number(a?.x || 0) + Number(a?.width || 0), Number(b?.x || 0) + Number(b?.width || 0));
  const bottom = Math.min(Number(a?.y || 0) + Number(a?.height || 0), Number(b?.y || 0) + Number(b?.height || 0));
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  if (intersection <= 0) return 0;
  const areaA = Math.max(1, Number(a?.width || 0) * Number(a?.height || 0));
  const areaB = Math.max(1, Number(b?.width || 0) * Number(b?.height || 0));
  return intersection / Math.min(areaA, areaB);
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  let same = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] === b[index]) same += 1;
  }
  return same / max;
}

function uniqueIds(values) {
  return Array.from(new Set(values.filter(Boolean).map(String)));
}
