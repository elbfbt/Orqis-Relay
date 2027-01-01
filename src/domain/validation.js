// Validation is a first-class code subsystem, never a prompt instruction.
/** @typedef {import('./types').ValidationResult} ValidationResult */
/** @typedef {import('./types').Claim} Claim */

/** @param {unknown} value */
export function parseClaims(value) {
  let obj = value;
  if (typeof value === "string") {
    const match = value.match(/\{[\s\S]*\}/);
    if (!match) return { claims: [], searchesTried: [], notFound: [], malformed: true };
    try { obj = JSON.parse(match[0]); } catch { return { claims: [], searchesTried: [], notFound: [], malformed: true }; }
  }
  if (!obj || typeof obj !== "object") return { claims: [], searchesTried: [], notFound: [], malformed: true };
  const o = /** @type {Record<string, unknown>} */ (obj);
  const claims = Array.isArray(o.claims) ? o.claims.filter((c) => c && typeof c === "object" && typeof c.field === "string" && typeof c.value === "string") : [];
  return {
    claims,
    searchesTried: Array.isArray(o.searchesTried) ? o.searchesTried.filter((x) => typeof x === "string") : [],
    notFound: Array.isArray(o.notFound) ? o.notFound.filter((x) => typeof x === "string") : [],
    malformed: false,
  };
}

/** Code gate: quote on page, numbers match quote, source fetched in this run. */
export function verifyClaim(claim, sources) {
  /** @typedef {{ id: string, url: string, text: string, official?: boolean, fetchedAt?: number }} Source */
  const source = sources.find((s) => s.id === claim.sourceId);
  if (!source || !source.fetchedAt) return { ok: false, reason: "Source not fetched in this run" };
  if (!claim.quote || !source.text.includes(claim.quote)) return { ok: false, reason: "Quote not on page" };
  const inValue = (claim.value.match(/-?\d[\d,.]*/g) ?? []).map((x) => x.replace(/,/g, ""));
  const inQuote = (claim.quote.match(/-?\d[\d,.]*/g) ?? []).map((x) => x.replace(/,/g, ""));
  if (inValue.some((n) => !inQuote.includes(n))) return { ok: false, reason: "Numbers do not match quote" };
  return { ok: true, reason: "" };
}

/**
 * @param {{ output: unknown, require: string[], sources?: { id: string, url: string, text: string, official?: boolean, fetchedAt?: number }[], officialFields?: string[], modelGate?: (claims: Claim[]) => Promise<{ ok: boolean, reasons: string[], failedFields: string[] }> }} input
 * @returns {Promise<ValidationResult>}
 */
export async function validateResult(input) {
  const sources = input.sources ?? [];
  const { claims, notFound, malformed } = parseClaims(input.output);
  /** @type {string[]} */
  const reasons = [];
  if (malformed) reasons.push("Structured output is malformed");
  /** @type {string[]} */
  const failedFields = [];
  /** @type {Claim[]} */
  const passed = [];

  for (const field of input.require) {
    const found = claims.filter((c) => c.field === field);
    if (!found.length) { failedFields.push(field); reasons.push(`${field}: missing`); continue; }
    let ok = false;
    for (const c of found) {
      const check = verifyClaim(c, sources);
      if (!check.ok) { reasons.push(`${field}: ${check.reason}`); continue; }
      if ((input.officialFields ?? []).includes(field)) {
        const src = sources.find((s) => s.id === c.sourceId);
        if (!src?.official) { reasons.push(`${field}: official source required`); continue; }
      }
      ok = true;
      passed.push(c);
      break;
    }
    if (!ok) failedFields.push(field);
  }
  if (input.modelGate) {
    const gate = await input.modelGate(passed);
    if (!gate.ok) { reasons.push(...gate.reasons); failedFields.push(...gate.failedFields); }
  }
  const uniqueFailed = [...new Set(failedFields)];
  for (const f of notFound) if (!uniqueFailed.includes(f)) uniqueFailed.push(f);
  const score = input.require.length ? (input.require.length - uniqueFailed.length) / input.require.length : 1;
  return {
    passed: uniqueFailed.length === 0 && reasons.length === 0,
    score,
    reasons,
    failedFields: uniqueFailed,
    reworkRequired: uniqueFailed.length > 0,
  };
}

/** Code decides rework vs terminal failure; retries only failed fields. */
export function reworkDecision(result, task, { maxAttempts = 3 } = {}) {
  if (result.passed) return { action: "PASS", failedFields: [] };
  if ((task.attempts ?? 0) < (task.maxRetries ?? 2) && (task.attempts ?? 0) + 1 < maxAttempts) {
    return { action: "REWORK", failedFields: result.failedFields };
  }
  return { action: "UNRESOLVED", failedFields: result.failedFields };
}
