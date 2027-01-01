// One registry for models and providers. Limits are data, not code paths;
// re-check official pages before changing DATE_CHECKED (see FREE_LIMITS.md).
/** @typedef {import('./types').ModelInfo} ModelInfo */
/** @typedef {import('./types').ProviderInfo} ProviderInfo */
import { MODELS } from "../../relay.js";

export const DATE_CHECKED = "2027-01-01";

/** @type {Record<string, Omit<ModelInfo, 'id'|'provider'|'model'|'name'|'freeTier'|'dateChecked'>>} */
const META = {
  oss120: { context: 131072, vision: false, effort: true, trainsOnData: false, limits: { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 }, priceKnownFree: true },
  qwen: { context: 131072, vision: true, effort: true, trainsOnData: false, limits: { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 }, priceKnownFree: true },
  oss20: { context: 131072, vision: false, effort: true, trainsOnData: false, limits: { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 }, priceKnownFree: true },
  orfree: { context: 0, vision: false, effort: false, trainsOnData: false, limits: { rpm: 20, rpd: 50, tpm: 0, tpd: 0 }, priceKnownFree: true },
  gemini: { context: 0, vision: true, effort: false, trainsOnData: true, limits: null, priceKnownFree: true },
};

/** @type {ModelInfo[]} */
export const MODEL_REGISTRY = MODELS.map((m) => ({
  id: m.id,
  provider: m.p,
  model: m.model,
  name: m.name,
  freeTier: /** @type {true} */ (true),
  dateChecked: DATE_CHECKED,
  ...META[m.id],
}));

/** @type {ProviderInfo[]} */
export const PROVIDER_REGISTRY = [
  { id: "groq", type: "llm", freeTier: true, requiresPayment: false, cost: { mode: "free", hardLimit: true }, capabilities: { streaming: true, structuredOutput: true, tools: false } },
  { id: "openrouter", type: "llm", freeTier: true, requiresPayment: false, cost: { mode: "free", hardLimit: true }, capabilities: { streaming: true, structuredOutput: true, tools: false } },
  { id: "gemini", type: "llm", freeTier: true, requiresPayment: false, cost: { mode: "free", hardLimit: true }, capabilities: { streaming: true, structuredOutput: true, tools: false } },
];

/** @param {string} id */
export const getModel = (id) => MODEL_REGISTRY.find((m) => m.id === id) ?? null;
/** @param {string} id */
export const getProvider = (id) => PROVIDER_REGISTRY.find((p) => p.id === id) ?? null;

/** Registry is the only source of selectable models: unregistered = impossible. */
export function assertRegistered(modelId) {
  if (!getModel(modelId)) throw new Error(`Unregistered model: ${modelId}`);
  return /** @type {ModelInfo} */ (getModel(modelId));
}
