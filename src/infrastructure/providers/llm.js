// LLMProvider adapter over the existing relay egress function. Keys never
// appear in prompts, events or responses; only the resolved model does.
/** @typedef {import('../../domain/types').LLMProvider} LLMProvider */
/** @typedef {import('../../domain/types').LLMRequest} LLMRequest */
import { ask, MODELS } from "../../../relay.js";
import { MODEL_REGISTRY, getModel } from "../../domain/model-registry.js";
import { assertZeroCost } from "../../domain/cost-policy.js";
import { PolicyViolationError } from "../../domain/errors.js";

/**
 * @param {{ credentials: Record<string,string>, quotas?: Record<string, any> }} deps
 */
export function createUserLLMProvider(deps) {
  const credentials = deps.credentials;
  return /** @type {LLMProvider} */ ({
    id: "user-scoped-registry",
    async listModels() { return MODEL_REGISTRY.filter((m) => !!credentials[m.provider]); },
    async generate(request) {
      const model = MODEL_REGISTRY.find((m) => m.model === request.model);
      if (!model) throw new PolicyViolationError("Model is not in the free registry");
      assertZeroCost({ provider: model.provider, freeTier: model.freeTier, requiresPayment: false, cost: 0 });
      if (!credentials[model.provider]) throw new PolicyViolationError("No credential configured for this provider by this user");
      const descriptor = MODELS.find((m) => m.id === model.id);
      const text = await ask({}, descriptor, request.messages, request.effort, credentials);
      return { text, model: model.model };
    },
    async getQuota() {
      const q = deps.quotas ?? {};
      return {
        provider: "user-scoped-registry", requestsUsed: 0,
        requestsRemaining: Math.max(0, 100 - Object.values(q).reduce((n, x) => n + (x.requestsUsed ?? 0), 0)),
        tokensUsed: 0, resetAt: 0, status: "UNKNOWN", reported: false,
      };
    },
  });
}
