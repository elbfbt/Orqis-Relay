// BYOK credential vault: session-only by default; persistent entries are
// AES-GCM ciphertext under a Worker secret (never plaintext in D1).
/** @typedef {import('../../domain/types').ProviderConfigView} ProviderConfigView */
import { PROVIDER_REGISTRY } from "../../domain/model-registry.js";
import { PolicyViolationError, AuthorizationError } from "../../domain/errors.js";
import { credentialReference } from "../../application/credentials.js";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Store contract: a D1 adapter can replace this without touching the vault. */
export function memoryStore() {
  /** @type {Map<string, { value: string, expiresAt: number | null }>} */
  const m = new Map();
  return {
    async get(k) { const e = m.get(k); if (!e) return null; if (e.expiresAt && e.expiresAt <= Date.now()) { m.delete(k); return null; } return e.value; },
    async set(k, v, ttlMs) { m.set(k, { value: v, expiresAt: ttlMs ? Date.now() + ttlMs : null }); },
    async delete(k) { m.delete(k); },
    async keys(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
  };
}

/** D1 adapter. Unused until the owner wires a real `DB` binding + migration. */
export function d1Store(db) {
  return {
    async get(k) { const r = await db.prepare("SELECT value, expires_at FROM credentials WHERE key = ?").bind(k).first(); if (!r) return null; if (r.expires_at && r.expires_at <= Date.now()) { await this.delete(k); return null; } return r.value; },
    async set(k, v, ttlMs) { await db.prepare("INSERT INTO credentials (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at").bind(k, v, ttlMs ? Date.now() + ttlMs : null).run(); },
    async delete(k) { await db.prepare("DELETE FROM credentials WHERE key = ?").bind(k).run(); },
    async keys(prefix) { const r = await db.prepare("SELECT key FROM credentials WHERE key LIKE ?").bind(prefix + "%").all(); return r.results.map((x) => x.key); },
  };
}

/** @param {string} secret */
async function deriveKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`orqis-credential-vault:${secret}`));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * @param {{ store?: any, encryptionSecret?: string, now?: () => number }} [opts]
 */
export function createCredentialVault(opts = {}) {
  const store = opts.store ?? memoryStore();
  const now = opts.now ?? (() => Date.now());
  /** @type {Map<string, string>} */
  const references = new Map();
  return {
    /**
     * @param {{ userId: string, provider: string, key: string, scope?: "session"|"persistent" }} input
     */
    async put({ userId, provider, key, scope = "session" }) {
      if (!PROVIDER_REGISTRY.some((p) => p.id === provider)) throw new PolicyViolationError("Provider is not registered as a free-tier provider");
      if (typeof key !== "string" || key.length < 8 || key.length > 512 || /\s/.test(key)) throw new PolicyViolationError("Invalid credential");
      if (scope === "persistent") {
        if (!opts.encryptionSecret) throw new PolicyViolationError("Persistent storage needs CREDENTIAL_ENCRYPTION_KEY; use session-only instead");
        const ckey = await deriveKey(opts.encryptionSecret);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ckey, new TextEncoder().encode(key));
        const payload = JSON.stringify({ iv: btoa(String.fromCharCode(...iv)), data: btoa(String.fromCharCode(...new Uint8Array(cipher))) });
        await store.set(`cred:${userId}:${provider}`, payload);
      } else {
        await store.set(`session:${userId}:${provider}`, key, SESSION_TTL_MS);
      }
      const ref = await credentialReference(provider, userId);
      references.set(`${userId}:${provider}`, ref);
      return { credentialReference: ref, scope };
    },
    /** @param {string} userId @param {string} provider */
    async get(userId, provider) {
      const session = await store.get(`session:${userId}:${provider}`);
      if (session) return session;
      const enc = await store.get(`cred:${userId}:${provider}`);
      if (!enc) return null;
      if (!opts.encryptionSecret) return null;
      try {
        const { iv, data } = JSON.parse(enc);
        const ckey = await deriveKey(opts.encryptionSecret);
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Uint8Array.from(atob(iv), (c) => c.charCodeAt(0)) }, ckey, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
        return new TextDecoder().decode(plain);
      } catch { return null; }
    },
    /** @param {string} userId @returns {Promise<ProviderConfigView[]>} */
    async list(userId) {
      const prefix = `session:${userId}:`, credPrefix = `cred:${userId}:`;
      const keys = await store.keys(`session:${userId}:`);
      const credKeys = await store.keys(credPrefix);
      /** @type {ProviderConfigView[]} */
      const out = [];
      for (const k of keys) {
        const provider = k.slice(prefix.length);
        out.push({ provider, enabled: true, scope: "session", credentialReference: references.get(`${userId}:${provider}`) ?? "cred_session", credentialLabel: "Your API key" });
      }
      for (const k of credKeys) {
        const provider = k.slice(credPrefix.length);
        if (out.some((x) => x.provider === provider)) continue;
        out.push({ provider, enabled: true, scope: "persistent", credentialReference: references.get(`${userId}:${provider}`) ?? "cred_encrypted", credentialLabel: "Your API key" });
      }
      return out;
    },
    /** @param {string} userId @param {string} provider */
    async remove(userId, provider) {
      await store.delete(`session:${userId}:${provider}`);
      await store.delete(`cred:${userId}:${provider}`);
      references.delete(`${userId}:${provider}`);
    },
    /** No raw value ever leaves this vault through a listing, log or event. */
    async redactedDump(userId) { return (await this.list(userId)).map((x) => ({ ...x })); },
    /** @param {string} userId @param {string} otherUserId */
    assertIsolation(userId, otherUserId) { if (userId !== otherUserId) throw new AuthorizationError("Credential belongs to another user"); return true; },
    now,
  };
}
