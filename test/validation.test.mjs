// Validation subsystem: schema, completeness, sources, rework, exhaustion.
import test from "node:test";
import assert from "node:assert/strict";
import { validateResult, reworkDecision, parseClaims, verifyClaim } from "../src/domain/validation.js";
import { SOURCES, claimsOutput } from "./mocks.mjs";
import { makeTask } from "../src/domain/workflow.js";

test("structured output parsing and malformed JSON", () => {
  assert.equal(parseClaims("not json").malformed, true);
  const p = parseClaims('Here: {"claims":[{"field":"tuition","value":"3000 EUR"}],"notFound":["deadline"],"searchesTried":["q"]}');
  assert.equal(p.malformed, false);
  assert.equal(p.claims.length, 1);
  assert.deepEqual(p.notFound, ["deadline"]);
});

test("successful validation for every required field with a real quote", async () => {
  const r = await validateResult({ output: claimsOutput(["tuition", "eligibility"]), require: ["tuition", "eligibility"], sources: SOURCES, officialFields: ["eligibility"] });
  assert.equal(r.passed, true);
  assert.equal(r.score, 1);
  assert.equal(r.reworkRequired, false);
  assert.deepEqual(r.reasons, []);
});

test("failed validation: missing field, quote not on page, numbers mismatch, unofficial source", async () => {
  const missing = await validateResult({ output: claimsOutput(["tuition"]), require: ["tuition", "deadline"], sources: SOURCES });
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.failedFields, ["deadline"]);
  assert.equal(missing.reworkRequired, true);

  const badQuote = { claims: [{ field: "tuition", value: "3000 EUR", sourceId: "src-1", quote: "Not on this page" }] };
  assert.equal((await validateResult({ output: JSON.stringify(badQuote), require: ["tuition"], sources: SOURCES })).reasons[0].includes("Quote not on page"), true);

  const badNumber = { claims: [{ field: "tuition", value: "9000 EUR", sourceId: "src-1", quote: "Tuition is 3000 EUR per year" }] };
  assert.equal((await validateResult({ output: JSON.stringify(badNumber), require: ["tuition"], sources: SOURCES })).reasons[0].includes("Numbers do not match"), true);

  const notFetched = { claims: [{ field: "tuition", value: "3000 EUR", sourceId: "src-1", quote: "Tuition is 3000 EUR per year" }] };
  assert.equal(verifyClaim(notFetched.claims[0], [{ ...SOURCES[0], fetchedAt: undefined }]).ok, false);

  const unofficial = { claims: [{ field: "eligibility", value: "Egyptian applicants need a dental degree", sourceId: "src-2", quote: "Egyptian applicants need a dental degree" }] };
  const r = await validateResult({ output: JSON.stringify(unofficial), require: ["eligibility"], sources: [{ ...SOURCES[1], official: false }], officialFields: ["eligibility"] });
  assert.equal(r.passed, false);
  assert.ok(r.reasons.some((x) => /official source/.test(x)));
});

test("model gate can fail a claim; code decides the result", async () => {
  const r = await validateResult({
    output: claimsOutput(["tuition"]), require: ["tuition"], sources: SOURCES,
    modelGate: async () => ({ ok: false, reasons: ["Wrong program year"], failedFields: ["tuition"] }),
  });
  assert.equal(r.passed, false);
  assert.deepEqual(r.failedFields, ["tuition"]);
});

test("rework only failed fields, then UNRESOLVED after the retry cap", () => {
  const failing = { passed: false, score: 0.5, reasons: ["missing"], failedFields: ["tuition"], reworkRequired: true };
  const task = makeTask("a", { maxRetries: 2 });
  assert.deepEqual(reworkDecision(failing, task), { action: "REWORK", failedFields: ["tuition"] });
  task.attempts = 2;
  assert.equal(reworkDecision(failing, task).action, "UNRESOLVED");
  assert.equal(reworkDecision({ passed: true, failedFields: [], reasons: [], score: 1, reworkRequired: false }, task).action, "PASS");
});
