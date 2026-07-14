// Register membership — "does this row belong in the deliverable register at all?"
//
// This is a SEPARATE question from `isRegisterReviewItem` (pipeline.js), which only asks
// whether a row's review STATUS lets it through, and from `isAllowedTag` (validation.js),
// which only asks whether a tag is well-FORMED. Until 2026-07-14 nothing asked the
// membership question, so note labels, title-block fragments and drawing references were
// emitted as register rows.
//
// The rule comes from the manager's ground-truth register (doc DOC-EXAMPLE):
// every one of its 103 rows is Source type F / V / Vi / Vs — flange, valve,
// valve-instrument, valve-safety. That is, an INLINE PIPING COMPONENT. Equipment is not a
// row; it is named in the `Reference equipment` column. Lines are not rows. Notes are not
// rows.
//
// SCOPE CAVEAT: that rule is confirmed against ONE register. If a future register is found
// to contain equipment or line rows, EQUIPMENT/PIPELINE must come out of the exclusion set
// below — which is why the exclusion is a named set here rather than scattered conditionals.

/** Categories that can never be a register row. `unknown` is deliberately NOT here — see below. */
const NON_REGISTER_CATEGORIES = new Set(["annotation", "title_block", "pipeline", "equipment"]);

// DO NOT ADD "unknown" TO THE SET ABOVE.
// On the ground-truth document, 26 of 32 true positives were classified `unknown`: the
// category classifier is miscalibrated and routes real valves there. Excluding it raises
// precision on paper and craters recall (0.349 -> 0.070, measured). It is a bad trade and it
// has already been tried. tests/registerMembership.test.js pins this.

/**
 * Tag SHAPES that are self-evidently not component tags. These are general drawing-furniture
 * patterns, not a blocklist of strings observed on one document — a literal blocklist would
 * overfit to the single register we have.
 */
const JUNK_TAG_SHAPES = [
  { pattern: /^NOTE\s*\d*$/i, reason: "note label" },
  { pattern: /^(?:MOC|OC)[-\s]?\d+$/i, reason: "document/MOC reference" },
  { pattern: /\b(?:SCALE|REV\.|DRG|DWG|SHEET)\b/i, reason: "title-block text" },
  { pattern: /^\d{2}-[A-Z]{2}-[\d-]+(?:-[A-Z])?$/i, reason: "line number" }
];

/**
 * Why this row is not a register component, or "" if it is one.
 * @param {{category?: string, tag?: string}} row
 * @returns {string} Human-readable reason, suitable for a processing log.
 */
export function nonRegisterReason(row) {
  if (!row) return "no row";

  const tag = String(row.tag ?? "").trim();
  if (!tag) return "no tag";

  const category = String(row.category ?? "").trim().toLowerCase();
  if (NON_REGISTER_CATEGORIES.has(category)) return `non-register category: ${category}`;

  const junk = JUNK_TAG_SHAPES.find((shape) => shape.pattern.test(tag));
  if (junk) return `not a component tag (${junk.reason}): ${tag}`;

  return "";
}

/**
 * @param {{category?: string, tag?: string}} row
 * @returns {boolean} True if the row belongs in the deliverable register.
 */
export function isRegisterComponent(row) {
  return nonRegisterReason(row) === "";
}
