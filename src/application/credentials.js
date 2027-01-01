// BYOK: credentials are user-scoped. There is deliberately no global pool.
/** @typedef {import('../domain/types').Principal} Principal */
/** @typedef {import('../domain/types').CredentialMap} CredentialMap */
/** @typedef {import('../domain/types').ProviderConfigView} ProviderConfigView */
import { AuthorizationError, PolicyViolationError } from "../domain/errors.js";
import { PROVIDER_REGISTRY } from "../domain/model-registry.js";
import { redact } from "../domain/events.js";

/** Worker secret names for the owner's own keys. Guests never see these. */
export const SECRET_NAMES = { groq: "GROQ_API_KEY", openrouter: "OPENROUTER_API_KEY", gemini: "GEMINI_API_KEY" };

/** @param {Principal} principal @param {string} resourceUserId */
export function assertOwnership(principal, resourceUserId) {
  if (principal.userId !== resourceUserId) throw new AuthorizationError("Resource belongs to another user");
  return true;
}

/**
 * Resolve ONLY this principal's credentials.
 * Owner: own BYOK entries first, then their own Worker secrets.
 * Guest: own BYOK entries only — env secrets are unreachable.
 * @param {{ principal: Principal, vault: { get(userId: string, provider: string): Promise<string|null>, list(userId: string): Promise<{provider:string,enabled:boolean,scope:'session'|'persistent',credentialReference:string}[]>}, env: Record<string, unknown> }} input
 * @returns {Promise<CredentialMap>}
 */
export async function resolveCredentials({ principal, vault, env }) {
  /** @type {CredentialMap} */
  const out = {};
  for (const cfg of await vault.list(principal.userId)) {
    if (!cfg.enabled) continue;
    const key = await vault.get(principal.userId, cfg.provider);
    if (key) out[cfg.provider] = key;
  }
  if (principal.role === "owner") {
    for (const provider of PROVIDER_REGISTRY) {
      const secret = env[SECRET_NAMES[provider.id]];
      if (!out[provider.id] && typeof secret === "string" && secret) out[provider.id] = secret;
    }
  }
  return out;
}

/** Metadata only: no key, no plaintext, no credential reference that can be resolved by the client. */
export function describeProviders(principal, credentials, configs) {
  /** @type {ProviderConfigView[]} */
  const views = [];
  for (const provider of Object.keys(credentials)) {
    const cfg = configs.find((c) => c.provider === provider);
    views.push({
      provider,
      enabled: true,
      scope: cfg?.scope ?? "persistent",
      credentialReference: cfg?.credentialReference ?? "worker-secret",
      credentialLabel: "Your API key",
    });
  }
  return views;
}

/** Opaque reference: a short digest for display, never reversible. */
export async function credentialReference(provider, userId) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${userId}:${provider}:${crypto.randomUUID()}`));
  return "cred_" + [...new Uint8Array(bytes)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** No key may enter an agent prompt, skill text, event, log or error. */
export function assertNoSecretsInContext(context, credentials) {
  const text = typeof context === "string" ? context : JSON.stringify(context ?? {});
  for (const key of Object.values(credentials)) {
    if (key && text.includes(key)) throw new PolicyViolationError("Credential would enter agent context");
  }
  return redact(text);
}
