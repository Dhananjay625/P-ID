// Register vocabulary derivation — Source type (F/V/Vi/Vs) and Source subtype phrase from the tag's
// function code. Pins the contract that (a) recognized codes resolve to the reference register's
// exact controlled vocabulary, and (b) an unrecognized or code-less tag resolves to BLANK, never a
// guess. The exact-string asserts are the mutation guard: change any table value or the source-type
// code and these fail.

import test from "node:test";
import assert from "node:assert/strict";
import { tagFunctionCode, deriveRegisterVocabulary } from "../server/lib/registerVocabulary.js";

test("tagFunctionCode extracts the FIRST alphabetic segment, not a later spec/train code", () => {
  assert.equal(tagFunctionCode("360.1.RB.467"), "RB");
  assert.equal(tagFunctionCode("360.PSV.051"), "PSV");
  // A long tag with trailing pipe-spec codes: the function code is the first letter group.
  assert.equal(tagFunctionCode("007102.190.0.PM.009.450(18).DNV.P"), "PM");
  assert.equal(tagFunctionCode("pit-012"), "PIT"); // case-insensitive, space/hyphen tolerant
});

test("tagFunctionCode returns blank for code-less numeric tags and empty input", () => {
  assert.equal(tagFunctionCode("360.1.209"), "", "numeric flange tag has no function code");
  assert.equal(tagFunctionCode(""), "");
  assert.equal(tagFunctionCode(null), "");
  assert.equal(tagFunctionCode(undefined), "");
});

test("ISA-standard instrument codes derive the register's coded vocabulary", () => {
  assert.deepEqual(deriveRegisterVocabulary("360.1.PIT.012"), {
    sourceType: "Vi",
    sourceSubtype: "Transmitter, pressure indicator"
  });
  assert.deepEqual(deriveRegisterVocabulary("360.1.TIT.008"), {
    sourceType: "Vi",
    sourceSubtype: "Transmitter, temperature indicator"
  });
  assert.deepEqual(deriveRegisterVocabulary("360.PSV.051"), {
    sourceType: "Vs",
    sourceSubtype: "Valve, relief, pressure safety"
  });
  assert.deepEqual(deriveRegisterVocabulary("360.1.RO.003"), {
    sourceType: "Vi",
    sourceSubtype: "Orifice, restriction"
  });
});

test("plant-observed valve codes derive V + the register's valve subtype phrase", () => {
  assert.deepEqual(deriveRegisterVocabulary("360.1.RB.467"), {
    sourceType: "V",
    sourceSubtype: "Valve, ball"
  });
  assert.deepEqual(deriveRegisterVocabulary("360.1.PV.101"), {
    sourceType: "V",
    sourceSubtype: "Valve, globe"
  });
  assert.deepEqual(deriveRegisterVocabulary("360.1.BDV.001"), {
    sourceType: "V",
    sourceSubtype: "Valve, ball, blow down"
  });
});

test("unrecognized code and code-less tag resolve to BLANK — never a guessed classification", () => {
  // A flange's numeric tag: we genuinely cannot classify it from text, so both are blank.
  assert.deepEqual(deriveRegisterVocabulary("360.1.209"), { sourceType: "", sourceSubtype: "" });
  // An unknown letter code is not force-fit to the nearest known one.
  assert.deepEqual(deriveRegisterVocabulary("360.1.ZZ.999"), { sourceType: "", sourceSubtype: "" });
  assert.deepEqual(deriveRegisterVocabulary(""), { sourceType: "", sourceSubtype: "" });
});

test("the source-type code is exactly the register's coded set — no English words leak through", () => {
  const codes = ["360.1.RB.467", "360.PSV.051", "360.1.PIT.012", "360.1.209"].map(
    (tag) => deriveRegisterVocabulary(tag).sourceType
  );
  // Every value is one of the register's codes or blank; nothing like "Valve"/"Instrument".
  for (const code of codes) {
    assert.ok(["F", "V", "Vi", "Vs", ""].includes(code), `"${code}" is not a register source-type code`);
  }
});
