// User-scoped, capability-aware, capability-first-free LLM routing.
/** @typedef {import('../domain/types').Principal} Principal */
/** @typedef {import('../domain/types').CredentialMap} CredentialMap */
/** @typedef {import('../domain/types').ModelInfo} ModelInfo */
/** @typedef {import('../domain/types').ProviderQuota} ProviderQuota */
import { MODEL_REGISTRY, getProvider } from "../domain/model-registry.js";
import { assertZeroCost, ZERO_COST_MODE } from "../domain/cost-policy.js";
import { PolicyViolationError, QuotaExhaustedError } from "../domain/errors.js";

/**
 * @param {{ principal: Principal, credentials: CredentialMap, preferredModelId?: string,
 *   capabilities?: { vision?: boolean, effort?: boolean, minContext?: number },
 *   privateMode?: boolean, quota?: Record<string, ProviderQuota>, exclude?: string[],
 *   now?: () => number }} input
 * @returns {{ model: ModelInfo, reason: string, credentialSource: "Your API key" }}
 */
export function selectModel(input) {
  const { principal, credentials, preferredModelId, privateMode = false, quota = {}, exclude = [] } = input;
  const caps = input.capabilities ?? {};
  /** @type {{ model: ModelInfo, score: number, reason: string }[]} */
  const eligible = [];
  /** @type {string[]} */
  const rejects = [];
  for (const model of MODEL_REGISTRY) {
    // 3. Free-only policy, enforced in the backend.
    const decision = assertZeroCost({ provider: model.provider, freeTier: model.freeTier, requiresPayment: getProvider(model.provider)?.requiresPayment, cost: 0, freeQuota: 1 });
    if (decision === "reject") { rejects.push(`${model.provider}: paid`); continue; }
    // 2. User constraints + privacy.
    if (privateMode && model.trainsOnData) { rejects.push(`${model.id}: trains on prompts`); continue; }
    if (exclude.includes(model.id)) { rejects.push(`${model.id}: excluded after failure`); continue; }
    // 4. Capability compatibility.
    if (caps.vision && !model.vision) { rejects.push(`${model.id}: no vision`); continue; }
    if (caps.effort && !model.effort) { rejects.push(`${model.id}: no effort control`); continue; }
    // Unknown context (0) cannot be claimed as compatible.
    if (caps.minContext && (!model.context || model.context < caps.minContext)) { rejects.push(`${model.id}: context too small or unknown`); continue; }
    // 1. User-selected model takes precedence, but never overrides the free-only policy.
    if (preferredModelId && model.id !== preferredModelId) continue;
    // 5. Only providers this user has credentials for.
    if (!credentials[model.provider]) { rejects.push(`${model.provider}: no key for ${principal.userId}`); continue; }
    const q = quota[model.provider];
    if (q && (q.status === "EXHAUSTED" || q.status === "UNAVAILABLE")) { rejects.push(`${model.provider}: ${q.status}`); continue; }
    if (q && q.requestsRemaining <= 0) { rejects.push(`${model.provider}: no remaining requests`); continue; }
    // 6/7. Reliability then headroom.
    const score = (q?.reported ? 10 : 0) + (q ? q.requestsRemaining : 10) + (model.priceKnownFree ? 5 : 0) - (q?.status === "LIMITED" ? 20 : 0);
    eligible.push({ model, score, reason: preferredModelId ? "Your selected model" : `Free model with headroom on ${model.provider}` });
  }
  eligible.sort((a, b) => b.score - a.score);
  if (eligible.length) return { ...eligible[0], credentialSource: "Your API key" };
  // Never fall through to a paid resource: queue.
  throw new QuotaExhaustedError(`No eligible free model. Queue task until quota resets. (${rejects.join("; ")})`);
}

/** Capability-aware failover: re-run selection with the failed provider excluded. */
export function failover(input, failedModelId) {
  return selectModel({
    ...input,
    preferredModelId: undefined,
    exclude: [...(input.exclude ?? []), failedModelId],
  });
}

export { ZERO_COST_MODE, PolicyViolationError };
