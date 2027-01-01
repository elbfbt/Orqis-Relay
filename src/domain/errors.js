// Typed errors so the orchestrator can classify failures without string guessing.
/** @typedef {import('./types').ErrorClass} ErrorClass */

export class OrqisError extends Error {
  /** @param {string} message @param {string} code @param {ErrorClass} errorClass */
  constructor(message, code, errorClass) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.errorClass = errorClass;
  }
  /** Never put raw provider error bodies (which can echo a key) in user-facing text. */
  toPublic() { return { error: this.message, code: this.code }; }
}

export class PolicyViolationError extends OrqisError {
  constructor(message) { super(message, "POLICY_VIOLATION", "non-retryable"); }
}
export class AuthorizationError extends OrqisError {
  constructor(message = "Not allowed") { super(message, "NOT_AUTHORIZED", "non-retryable"); }
}
export class IllegalTransitionError extends OrqisError {
  constructor(from, to) { super(`Illegal state transition ${from} -> ${to}`, "ILLEGAL_TRANSITION", "non-retryable"); }
}
export class PlanValidationError extends OrqisError {
  constructor(message) { super(message, "INVALID_PLAN", "requires-user-action"); }
}
export class QuotaExhaustedError extends OrqisError {
  constructor(message) { super(message, "QUOTA_EXHAUSTED", "quota-exhausted"); }
}
export class ProviderUnavailableError extends OrqisError {
  constructor(message) { super(message, "PROVIDER_UNAVAILABLE", "retryable"); }
}
/** No user-scoped key exists: refuse the call, never fall back to a shared key. */
export class ProviderNotConfiguredError extends OrqisError {
  constructor(message = "Configure your AI provider to begin.") { super(message, "PROVIDER_NOT_CONFIGURED", "requires-user-action"); }
}
export class ValidationFailedError extends OrqisError {
  constructor(message) { super(message, "VALIDATION_FAILED", "retryable"); }
}
export class ComputeUnavailableError extends OrqisError {
  constructor(message) { super(message, "COMPUTE_UNAVAILABLE", "retryable"); }
}

/** @param {unknown} e @returns {ErrorClass} */
export function classifyError(e) {
  if (e instanceof OrqisError) return e.errorClass;
  const msg = String((e instanceof Error ? e.message : undefined) ?? e);
  if (/429|rate limit|quota|RESOURCE_EXHAUSTED/i.test(msg)) return "quota-exhausted";
  if (/402|billing|payment/i.test(msg)) return "requires-user-action";
  if (/timeout|timed out|503|502|500|network|fetch failed/i.test(msg)) return "retryable";
  return "non-retryable";
}

/** @param {unknown} e */
export function publicError(e) {
  if (e instanceof OrqisError) return e.toPublic();
  // Do not display raw stack traces or raw provider messages.
  return { error: "Request failed", code: "INTERNAL_ERROR" };
}
