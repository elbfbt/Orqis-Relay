// BYOK isolation: each user uses only their own provider credentials.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { fakeProvider, withFetch } from "./support.mjs";
import { createCredentialVault } from "../src/infrastructure/cloudflare/credential-vault.js";
import { resolveCredentials, assertNoSecretsInContext, assertOwnership } from "../src/application/credentials.js";
import { createMemoryFileStore } from "../src/infrastructure/database/memory-store.js";
import { createMockStorage, owner, guest } from "./mocks.mjs";
import { AuthorizationError, PolicyViolationError } from "../src/domain/errors.js";

const env = {
  APP_PASSWORD: "owner-password-test",
  GUEST_PASSWORD: "friend-password-test",
  SESSION_SECRET: "session-secret-test",
  GROQ_API_KEY: "OWNER_GROQ_KEY_12345",
  OPENROUTER_API_KEY: "OWNER_OR_KEY_12345",
};

const req = (path, body, cookie, opts = {}) => new Request(`https://example.test${path}`, {
  method: body ? "POST" : opts.method ?? "GET",
  headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json", ...(opts.headers ?? {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const read = async (r) => ({ status: r.status, body: await r.json(), headers: r.headers });

async function loginAs(password) {
  const r = await worker.fetch(req("/api/auth/login", { password }), env);
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie").split(";")[0];
}

test("owner and friend get separate signed sessions", async () => {
  const ownerCookie = await loginAs(env.APP_PASSWORD);
  const guestCookie = await loginAs(env.GUEST_PASSWORD);
  const a = await read(await worker.fetch(req("/api/auth/session", null, ownerCookie), env));
  const b = await read(await worker.fetch(req("/api/auth/session", null, guestCookie), env));
  assert.equal(a.body.role, "owner");
  assert.equal(a.body.userId, "owner");
  assert.equal(b.body.role, "guest");
  assert.notEqual(a.body.userId, b.body.userId);
  assert.equal(a.body.zeroCostMode, true);
  assert.ok(!JSON.stringify(a.body).includes("OWNER_GROQ_KEY_12345"));
  assert.ok(!ownerCookie.includes("owner-password-test"));
});

test("friend starts with no provider credentials and cannot inherit the owner's", async () => {
  // Use a fresh module-level vault state via a distinct guest login.
  const guestCookie = await loginAs(env.GUEST_PASSWORD);
  const models = await read(await worker.fetch(req("/api/models", null, guestCookie), env));
  assert.equal(models.status, 200);
  assert.deepEqual(models.body, []);
  const providers = await read(await worker.fetch(req("/api/providers", null, guestCookie), env));
  assert.deepEqual(providers.body.providers, []);
});

test("User A -> Key A, User B -> Key B; no key ever crosses users or reaches the browser", async () => {
  const ownerCookie = await loginAs(env.APP_PASSWORD);
  const guestCookie = await loginAs(env.GUEST_PASSWORD);
  const KEY_A = "KEY_A_GROQ_abcdefgh", KEY_B = "KEY_B_GROQ_abcdefgh";
  const a = await read(await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_A }, ownerCookie), env));
  const b = await read(await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_B }, guestCookie), env));
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  for (const r of [a, b]) assert.ok(!JSON.stringify(r.body).includes("KEY_"));
  assert.equal(a.body.credentialLabel, "Your API key");

  const provider = fakeProvider();
  await withFetch(provider, async () => {
    const guestChat = await read(await worker.fetch(req("/api/chat", { messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat" }, guestCookie), env));
    assert.equal(guestChat.status, 200);
    assert.equal(provider.seen.at(-1).url, "https://api.groq.com/openai/v1/chat/completions");
    const ownerChat = await read(await worker.fetch(req("/api/chat", { messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat" }, ownerCookie), env));
    assert.equal(ownerChat.status, 200);
    assert.equal(provider.seen.length, 2);
    // The adapter sends the resolved key in the Authorization header: check both.
    assert.equal(provider.seen[0].init.headers.authorization, `Bearer ${KEY_B}`);
    assert.equal(provider.seen[1].init.headers.authorization, `Bearer ${KEY_A}`);
    assert.ok(!JSON.stringify(provider.seen[0].init.headers).includes(KEY_A));
  });
});

test("resolveCredentials never builds a global pool", async () => {
  const vault = createCredentialVault({ store: createMockStorage() });
  await vault.put({ userId: "user-a", provider: "groq", key: "KEY_A_GROQ_abcdefgh" });
  await vault.put({ userId: "user-b", provider: "openrouter", key: "KEY_B_OR_abcdefgh" });
  const a = await resolveCredentials({ principal: owner, vault, env: {} });
  const b = await resolveCredentials({ principal: { ...guest, userId: "user-b" }, vault, env: {} });
  assert.deepEqual(Object.keys(a), []);
  assert.deepEqual(Object.keys(b), ["openrouter"]);
  assert.equal(await vault.get("user-b", "groq"), null);
  assert.throws(() => assertOwnership({ ...owner, userId: "user-b" }, "user-a"), AuthorizationError);
  vault.assertIsolation("user-a", "user-a");
  assert.throws(() => vault.assertIsolation("user-b", "user-a"), AuthorizationError);
});

test("agents, skills, events and errors cannot contain a key", async () => {
  const credentials = { groq: "KEY_A_GROQ_abcdefgh" };
  assert.throws(() => assertNoSecretsInContext({ goal: "use KEY_A_GROQ_abcdefgh" }, credentials), PolicyViolationError);
  assert.doesNotThrow(() => assertNoSecretsInContext({ goal: "research tuition" }, credentials));
});

test("accidental global provider secrets are never a fallback, even for the owner", async () => {
  const vault = createCredentialVault({ store: createMockStorage() });
  // env deliberately contains GROQ_API_KEY and OPENROUTER_API_KEY.
  const a = await resolveCredentials({ principal: owner, vault, env });
  const b = await resolveCredentials({ principal: guest, vault, env });
  assert.deepEqual(a, {});
  assert.deepEqual(b, {});
  await vault.put({ userId: "owner", provider: "groq", key: "OWNER_BYOK_KEY_12345" });
  const configured = await resolveCredentials({ principal: owner, vault, env });
  assert.deepEqual(configured, { groq: "OWNER_BYOK_KEY_12345" });
  assert.deepEqual(await resolveCredentials({ principal: guest, vault, env }), {});
});

test("session-only is the default; persistent storage is AES-GCM ciphertext", async () => {
  const store = createMockStorage();
  const vault = createCredentialVault({ store, encryptionSecret: "encryption-secret-test" });
  await vault.put({ userId: "user-a", provider: "groq", key: "SESSION_KEY_abcdefgh" });
  await vault.put({ userId: "user-a", provider: "openrouter", key: "PERSIST_KEY_abcdefgh", scope: "persistent" });
  assert.equal(await vault.get("user-a", "groq"), "SESSION_KEY_abcdefgh");
  assert.equal(await vault.get("user-a", "openrouter"), "PERSIST_KEY_abcdefgh");
  const raw = JSON.stringify([...store.raw.values()]);
  assert.ok(!raw.includes("PERSIST_KEY_abcdefgh")); // never plaintext at rest
  const list = await vault.list("user-a");
  assert.deepEqual(list.map((x) => x.scope).sort(), ["persistent", "session"]);
  assert.ok(list.every((x) => x.credentialLabel === "Your API key"));
  assert.ok(!JSON.stringify(list).includes("SESSION_KEY"));
  await vault.remove("user-a", "groq");
  assert.equal(await vault.get("user-a", "groq"), null);
  await assert.rejects(() => vault.put({ userId: "user-a", provider: "paid-provider", key: "PERSIST_KEY_abcdefgh" }), PolicyViolationError);
});

test("persistent storage is refused without an encryption secret", async () => {
  const vault = createCredentialVault({ store: createMockStorage() });
  await assert.rejects(() => vault.put({ userId: "user-a", provider: "groq", key: "SOME_KEY_abcdefgh", scope: "persistent" }), PolicyViolationError);
});

test("runs and files are owned server-side, not by obscure ids", async () => {
  const files = createMemoryFileStore();
  await files.save({ id: "f1", userId: "user-a", name: "transcript.pdf", mime: "application/pdf", size: 10 });
  assert.equal((await files.list("user-b")).length, 0);
  await assert.rejects(() => files.get("user-b", "f1"), AuthorizationError);
  await assert.rejects(() => files.save({ id: "f2", userId: "user-a", name: "../escape.pdf", mime: "application/pdf", size: 1 }), AuthorizationError);
});
