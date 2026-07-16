// Register vocabulary derivation.
//
// The client register's `Source type` and `Source subtype` columns are a CODED controlled
// vocabulary, not our coarse LLM category. Both are determined by the tag's FUNCTION CODE —
// the alphabetic group in a plant tag (`360.1.RB.467` -> `RB`). We derive them from the tag we
// already extracted; nothing here is invented, and an unrecognized code yields BLANK, never a
// guess.
//
// CALIBRATION HONESTY. Two tiers of evidence back the table, marked per entry:
//   ISA   — instrument codes that follow the universal ISA-5.1 convention (P=pressure,
//           T=temperature; I=indicate, T=transmit, S=safety, G=gauge, O=orifice). Safe on any plant.
//   PLANT — valve codes reverse-mapped from THIS reference register ("Example P&ID output — Sent
//           for AI 2.xlsx", 103 rows). Calibrated to this operator's tagging convention; may not
//           hold on another plant's drawings. Observed sample counts are recorded so the confidence
//           is visible rather than implied.
// The subtype PHRASE strings match the reference register's controlled vocabulary verbatim, so the
// derived value is directly comparable to a delivered register.
//
// DELIBERATELY NOT DERIVED. Flanges and monoflanges carry numeric or absent tags with no function
// code, so they resolve to blank here — they are identifiable only by SYMBOL, which this text path
// does not do. The document-level columns (Plant, Process, Insulation, Accessibility, Stream phase,
// Progressive n°) are single-document constants or a global counter; filling them from one register
// would be overfitting, so they are left to the export's empty defaults on purpose.

// FUNCTION CODE -> { register subtype phrase, register source-type code }. Frozen: this is a lookup
// table, never mutated at runtime.
const VOCABULARY_BY_FUNCTION_CODE = Object.freeze({
  // ISA-standard instrument codes (universal convention).
  PIT: { sourceSubtype: "Transmitter, pressure indicator", sourceType: "Vi" }, // ISA; 6 reference rows
  TIT: { sourceSubtype: "Transmitter, temperature indicator", sourceType: "Vi" }, // ISA; 3 reference rows
  PSV: { sourceSubtype: "Valve, relief, pressure safety", sourceType: "Vs" }, // ISA; 2 reference rows
  PG: { sourceSubtype: "Gauge, pressure", sourceType: "Vi" }, // ISA; 2 reference rows
  RO: { sourceSubtype: "Orifice, restriction", sourceType: "Vi" }, // ISA; 1 reference row

  // Plant-observed valve codes (calibrated to this register's tagging convention).
  RB: { sourceSubtype: "Valve, ball", sourceType: "V" }, // PLANT; 43 of 44 reference rows
  PV: { sourceSubtype: "Valve, globe", sourceType: "V" }, // PLANT; 6 reference rows
  RA: { sourceSubtype: "Valve, globe", sourceType: "V" }, // PLANT; 1 reference row (weak evidence)
  BDV: { sourceSubtype: "Valve, ball, blow down", sourceType: "V" } // PLANT; 1 reference row
});

const BLANK_VOCABULARY = Object.freeze({ sourceType: "", sourceSubtype: "" });

/**
 * Extract the primary FUNCTION CODE from a plant tag: the first purely-alphabetic, dot- or
 * space-separated segment. In `360.1.RB.467` that is `RB`; in `360.PSV.051` it is `PSV`. Later
 * alphabetic segments in a long tag are pipe-spec / train codes (`...PM.009.450(18).DNV.P` -> the
 * function code is `PM`, not `DNV`), so the FIRST match is taken. Returns "" when no letter-only
 * segment exists — e.g. the numeric flange tags `360.1.209`, which have no function code by design.
 *
 * @param {string} tag Raw tag string.
 * @returns {string} Upper-cased function code, or "" if none.
 */
export function tagFunctionCode(tag) {
  // Split on every plant-tag delimiter (dot, whitespace, hyphen, slash, underscore) so both the
  // dotted register grammar (`360.1.RB.467`) and hyphenated instrument tags (`PIT-012`) resolve.
  const segments = String(tag || "").split(/[.\s/_-]/);
  for (const segment of segments) {
    if (/^[A-Za-z]{1,5}$/.test(segment)) return segment.toUpperCase();
  }
  return "";
}

/**
 * Derive the register `Source type` code and `Source subtype` phrase from a tag. Returns blank for
 * both when the tag has no recognized function code — the honest result when the text alone cannot
 * classify the component (unknown code, or a flange/numeric tag with no code at all).
 *
 * @param {string} tag Raw tag string.
 * @returns {{ sourceType: string, sourceSubtype: string }}
 */
export function deriveRegisterVocabulary(tag) {
  const entry = VOCABULARY_BY_FUNCTION_CODE[tagFunctionCode(tag)];
  if (!entry) return { ...BLANK_VOCABULARY };
  return { sourceType: entry.sourceType, sourceSubtype: entry.sourceSubtype };
}
