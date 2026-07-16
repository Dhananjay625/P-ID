// OCR tag repair.
//
// OCR corrupts real component tags in a small number of REPEATABLE ways (measured on the
// ground-truth document, 2026-07-14 — 17 of 52 false positives were a real tag wearing one of
// these corruptions). This module undoes them.
//
// THE HONESTY RULE, and the whole reason this module is shaped the way it is:
//
//   A repair is accepted ONLY because the result matches the plant TAG GRAMMAR.
//   A repair is NEVER accepted because the result matches a known tag.
//
// This module has no access to the manager's register and must never be given one. Snapping a
// corrupted string to the nearest entry in the answer key would manufacture true positives and
// make every precision/recall number computed downstream meaningless — we would be scoring the
// answer key against itself. The tag GRAMMAR is a specification input, on the same footing as
// the Kimray reading guide. The tag LIST is the answer key. This module uses the first and is
// forbidden the second. tests/tagRepair.test.js pins that boundary.
//
// If a string cannot be made grammar-valid by one of the four known corrections, it is returned
// UNCHANGED. Refusing to guess is the correct behaviour: an unrepaired wrong tag is a visible
// false positive, whereas an invented one is a false positive disguised as a success.

/**
 * Plant tag grammar, observed across the register:
 *   NNN.N.CODE.NNN   e.g. 360.1.RB.443   (68/87)  — component with a function code
 *   NNN.N.NNN        e.g. 360.1.209      (18/87)  — flange-style, no function code
 *   NNN.CODE.NNN     e.g. 360.PSV.051    ( 1/87)  — system-level, subsystem omitted
 */
const TAG_GRAMMAR = [
  /^\d{3}\.\d\.[A-Z]{2,4}\.\d{3}$/,
  /^\d{3}\.\d\.\d{3}$/,
  /^\d{3}\.[A-Z]{2,4}\.\d{3}$/
];

/** Nominal diameters seen on these drawings. A DN fused to a tag is the commonest corruption. */
const DN_VALUES = new Set(["15", "20", "25", "40", "50", "80", "100", "150", "200", "250", "300"]);

/** Non-tag spec tokens that ride along with a DN in a line callout, e.g. "25.FL." */
const SPEC_TOKENS = new Set(["FL", "FLG", "T", "H", "C"]);

/**
 * OCR glyph confusions, applied ONLY inside an alphabetic function-code segment.
 * Never applied to the serial: digits there are DATA (443 must not become 44B).
 */
const GLYPH_CONFUSIONS = new Map([["8", "B"], ["1", "I"], ["0", "O"], ["5", "S"], ["6", "G"], ["2", "Z"]]);

/** @param {string} tag @returns {boolean} True if `tag` is already a well-formed plant tag. */
export function matchesTagGrammar(tag) {
  const value = String(tag ?? "").trim().toUpperCase();
  return TAG_GRAMMAR.some((pattern) => pattern.test(value));
}

/** Rewrite a segment's digits to the letters OCR most likely mistook them for. */
function deglyph(segment) {
  return segment.replace(/[0-9]/g, (digit) => GLYPH_CONFUSIONS.get(digit) ?? digit);
}

/**
 * Candidate reconstructions of a corrupted tag, cheapest correction first. Each is a HYPOTHESIS;
 * the caller keeps one only if it satisfies the grammar.
 */
function* candidates(segments) {
  // Class 3 — glyph confusion in the code segment. Try repairing any segment that is a mix of
  // letters and digits (a pure-digit segment is a serial and is left alone).
  const deglyphed = segments.map((seg) => (/[A-Z]/.test(seg) && /[0-9]/.test(seg) ? deglyph(seg) : seg));
  yield deglyphed;

  // Class 1 — a DN, optionally followed by a spec token, fused onto the front.
  for (const base of [segments, deglyphed]) {
    let start = 0;
    if (DN_VALUES.has(base[0])) start = 1;
    if (start === 1 && SPEC_TOKENS.has(base[1])) start = 2;
    if (start > 0) yield base.slice(start);
  }

  // Class 2 — a DN fused onto the tail of the serial ("...586" + "20" -> "58620").
  for (const base of [segments, deglyphed]) {
    const last = base[base.length - 1];
    if (!/^\d{4,}$/.test(last)) continue;
    for (const dn of DN_VALUES) {
      if (last.endsWith(dn) && last.length - dn.length === 3) {
        yield [...base.slice(0, -1), last.slice(0, -dn.length)];
      }
    }
  }

  // Class 4 — a duplicated/echoed system prefix in the middle ("360.1.60.1.TIT.052").
  // Keep the leading system+subsystem and the trailing code+serial, drop the echo between.
  for (const base of [segments, deglyphed]) {
    if (base.length > 4) yield [base[0], base[1], base[base.length - 2], base[base.length - 1]];
  }
}

/**
 * @param {string} rawTag
 * @returns {{tag: string, repaired: boolean, correction: string}}
 *   `tag` is the repaired tag, or `rawTag` verbatim if no grammar-valid repair exists.
 */
export function repairTag(rawTag) {
  const original = String(rawTag ?? "").trim();
  if (!original) return { tag: original, repaired: false, correction: "" };

  const upper = original.toUpperCase();
  if (matchesTagGrammar(upper)) return { tag: original, repaired: false, correction: "" };

  const segments = upper.split(".").filter(Boolean);
  for (const candidate of candidates(segments)) {
    const rebuilt = candidate.join(".");
    // The grammar is the ONLY acceptance test. No register lookup, by design.
    if (matchesTagGrammar(rebuilt)) {
      return { tag: rebuilt, repaired: true, correction: `${original} -> ${rebuilt}` };
    }
  }

  // Unrepairable: hand it back untouched rather than invent a plausible tag.
  return { tag: original, repaired: false, correction: "" };
}

/**
 * Repair an LLM result's tag so the DETERMINISTIC GATE can judge the corrected tag rather than the raw
 * one. Ordering matters and was the Phase 1.5 defect: `validateExtractionResult` ran at pipeline.js:186
 * on the raw tag and could reject it as `invalid_tag_pattern`, while `repairTag` only ran later, inside
 * `assembleValidatedRow` (:194). Three real tags (360.1.RB.576/.453/.569) were stored with the CORRECT
 * repaired tag AND a rejection for a defect that no longer existed.
 *
 * This changes ONLY the ordering. `repairTag`'s rules are untouched: a repair is still accepted solely
 * because it satisfies the plant tag GRAMMAR, never because it matches a known tag. Junk that cannot be
 * made grammar-valid is returned unchanged, and the gate still rejects it.
 *
 * `evidenceText` is deliberately NOT rewritten: it records what OCR actually SAW, and `hasOcrEvidence`
 * matches against it. Rewriting it would fake the evidence trail for a correction we made ourselves.
 *
 * @param {{tag?: string}} result Raw AI result.
 * @returns {{result: object, repair: {tag: string, repaired: boolean, correction: string}}}
 */
export function repairResult(result) {
  const repair = repairTag(result?.tag);
  if (!repair.repaired) return { result, repair };
  return { result: { ...result, tag: repair.tag }, repair };
}
