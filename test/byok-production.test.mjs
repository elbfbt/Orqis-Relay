// Final production BYOK audit: global provider secrets must never be a fallback.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { fakeProvider, withFetch } from "./support.mjs";
import { resolveCredentials } from "../src/application/credentials.js";
import { createCredentialVault } from "../src/infrastructure/cloudflare/credential-vault.js";
import { redact } from "../src/domain/events.js";
import { publicError, ProviderNotConfiguredError } from "../src/domain/errors.js";
import { createMockStorage, owner } from "./mocks.mjs";

const env = {
  APP_PASSWORD: "owner-password-test",
  GUEST_PASSWORD: "friend-password-test",
  SESSION_SECRET: "session-secret-test",
  // Deliberately present as accidental global Worker provider secrets.
  GROQ_API_KEY: "GLOBAL_GROQ_KEY_12345",
  OPENROUTER_API_KEY: "GLOBAL_OR_KEY_12345",
  GEMINI_API_KEY: "GLOBAL_GEMINI_KEY_12345",
};
const GLOBALS = ["GLOBAL_GROQ_KEY_12345", "GLOBAL_OR_KEY_12345", "GLOBAL_GEMINI_KEY_12345"];
const KEY_A = "KEY_A_GROQ_abcdefgh", KEY_B = "KEY_B_GROQ_abcdefgh";
let ipSeq = 0;
const req = (path, body, cookie, method) => new Request(`https://example.test${path}`, {
  method: method ?? (body ? "POST" : "GET"),
  headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json", "cf-connecting-ip": `192.0.2.${(ipSeq++ % 200) + 1}` },
  body: body ? JSON.stringify(body) : undefined,
});
const read = async (r) => ({ status: r.status, body: await r.json() });
const text = async (r) => ({ status: r.status, body: await r.text() });
const login = async (pw) => (await worker.fetch(req("/api/auth/login", { password: pw }), env)).headers.get("set-cookie").split(";")[0];
const chat = (body, cookie) => req("/api/chat", { messages: [{ role: "user", content: "q" }], mode: "chat", ...body }, cookie);
const plan = () => [
  { id: "a", role: "researcher", goal: "Research a", needs: [], skills: [], tools: [], require: [], maxRetries: 1, state: "PENDING", attempts: 0 },
];
const noKeyLeak = (payload) => { for (const k of [...GLOBALS, KEY_A, KEY_B]) assert.ok(!String(payload).includes(k), `leaked ${k}`); };

test("accidental global provider secrets are ignored by resolveCredentials", async () => {
  const vault = createCredentialVault({ store: createMockStorage() });
  assert.deepEqual(await resolveCredentials({ principal: owner, vault, env }), {});
  await vault.put({ userId: "owner", provider: "groq", key: KEY_A });
  assert.deepEqual(await resolveCredentials({ principal: owner, vault, env }), { groq: KEY_A });
});

test("no configured user key: every provider request is clearly refused, no fallback, no egress", async () => {
  const ownerCookie = await login(env.APP_PASSWORD);
  const guestCookie = await login(env.GUEST_PASSWORD);
  const provider = fakeProvider();
  await withFetch(provider, async () => {
    for (const cookie of [ownerCookie, guestCookie]) {
      const models = await read(await worker.fetch(req("/api/models", null, cookie), env));
      const registry = await read(await worker.fetch(req("/api/registry", null, cookie), env));
      const providers = await read(await worker.fetch(req("/api/providers", null, cookie), env));
      const health = await read(await worker.fetch(req("/api/health", null, cookie), env));
      assert.deepEqual(models.body, []);
      assert.deepEqual(registry.body.models, []);
      assert.deepEqual(providers.body.providers, []);
      assert.deepEqual(health.body.providers, []);
      noKeyLeak(JSON.stringify([models.body, registry.body, providers.body, health.body]));
      for (const [path, body] of [
        ["/api/chat", { messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat" }],
        ["/api/chat/stream", { messages: [{ role: "user", content: "q" }], ids: ["qwen"] }],
        ["/api/runs", { objective: "Compare programs", mode: "auto", plan: plan() }],
      ]) {
        const r = await read(await worker.fetch(req(path, body, cookie), env));
        assert.equal(r.status, 400, `${path} status`);
        assert.equal(r.body.code, "PROVIDER_NOT_CONFIGURED", `${path} code`);
        assert.match(r.body.error, /Configure your AI provider/);
        noKeyLeak(JSON.stringify(r.body));
      }
    }
  });
  assert.equal(provider.seen.length, 0); // no provider call attempted
});

test("a configured user key is used verbatim; global keys never appear in requests or responses", async () => {
  const cookie = await login(env.APP_PASSWORD);
  const add = await read(await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_A }, cookie), env));
  assert.equal(add.status, 200);
  assert.equal(add.body.credentialLabel, "Your API key");
  noKeyLeak(JSON.stringify(add.body));
  const provider = fakeProvider();
  await withFetch(provider, async () => {
    const r = await read(await worker.fetch(chat({ ids: ["oss120"] }, cookie), env));
    assert.equal(r.status, 200);
    assert.equal(provider.seen.length, 1);
    assert.equal(provider.seen[0].init.headers.authorization, `Bearer ${KEY_A}`);
    noKeyLeak(JSON.stringify(r.body));
    noKeyLeak(JSON.stringify(provider.seen[0].body));
  });
  const streamProvider = async (url, init) => new Response(
    new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')); c.close(); } }),
    { status: 200 },
  );
  const original = globalThis.fetch;
  globalThis.fetch = streamProvider;
  try {
    const seen = [];
    globalThis.fetch = async (url, init) => { seen.push(init.headers.authorization); return streamProvider(url, init); };
    const stream = await text(await worker.fetch(req("/api/chat/stream", { messages: [{ role: "user", content: "q" }], ids: ["qwen"] }, cookie), env));
    assert.equal(stream.status, 200);
    assert.match(stream.body, /"delta":"ok"/);
    assert.deepEqual(seen, [`Bearer ${KEY_A}`]);
    noKeyLeak(stream.body);
  } finally { globalThis.fetch = original; }
});

test("User A -> Key A, User B -> Key B; removal fails later calls instead of falling back", async () => {
  const a = await login(env.APP_PASSWORD);
  const b = await login(env.GUEST_PASSWORD);
  await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_A }, a), env);
  await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_B }, b), env);
  const provider = fakeProvider();
  await withFetch(provider, async () => {
    assert.equal((await read(await worker.fetch(chat({ ids: ["oss120"] }, a), env))).status, 200);
    assert.equal((await read(await worker.fetch(req("/api/chat", { messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat" }, b), env))).status, 200);
    assert.deepEqual(provider.seen.map((c) => c.init.headers.authorization), [`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
    // A removes their key. Global env secrets still exist; nothing may fill the gap.
    const removed = await read(await worker.fetch(req("/api/providers/groq", null, a, "DELETE"), env));
    assert.equal(removed.body.ok, true);
    provider.seen.length = 0;
    const blocked = await read(await worker.fetch(chat({ ids: ["oss120"] }, a), env));
    assert.equal(blocked.status, 400);
    assert.equal(blocked.body.code, "PROVIDER_NOT_CONFIGURED");
    const blockedStream = await read(await worker.fetch(req("/api/chat/stream", { messages: [{ role: "user", content: "q" }], ids: ["qwen"] }, a), env));
    assert.equal(blockedStream.body.code, "PROVIDER_NOT_CONFIGURED");
    const blockedRun = await read(await worker.fetch(req("/api/runs", { objective: "Compare programs", plan: plan() }, a), env));
    assert.equal(blockedRun.body.code, "PROVIDER_NOT_CONFIGURED");
    assert.equal(provider.seen.length, 0);
    // B's own key is unaffected and still used.
    assert.equal((await read(await worker.fetch(req("/api/chat", { messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat" }, b), env))).status, 200);
    assert.equal(provider.seen[0].init.headers.authorization, `Bearer ${KEY_B}`);
  });
});

test("run events, errors and public API responses never contain a raw key", async () => {
  const cookie = await login(env.APP_PASSWORD);
  await worker.fetch(req("/api/providers", { provider: "groq", apiKey: KEY_A }, cookie), env);
  const provider = fakeProvider();
  let created;
  await withFetch(provider, async () => {
    created = await read(await worker.fetch(req("/api/runs", { objective: "Compare programs", mode: "auto", plan: plan() }, cookie), env));
  });
  assert.equal(created.status, 200);
  assert.ok(created.body.events.length > 0);
  noKeyLeak(JSON.stringify(created.body));
  const run = await read(await worker.fetch(req(`/api/runs/${created.body.runId}`, null, cookie), env));
  noKeyLeak(JSON.stringify(run.body));
  assert.ok(run.body.events.every((e) => !GLOBALS.concat(KEY_A, KEY_B).some((k) => JSON.stringify(e).includes(k))));
  for (const c of provider.seen) {
    assert.equal(c.init.headers.authorization, `Bearer ${KEY_A}`);
    noKeyLeak(JSON.stringify(c.body));
  }
  assert.equal(publicError(new Error(`upstream echoed ${KEY_A}`)).error, "Request failed");
  for (const shaped of ["gsk_FAKEKEY12345678", "sk-or-v1-FAKEKEY12345678", "AIzaFAKEKEY12345678", "Bearer FAKEKEY12345678", "api_key=FAKEKEY12345678"]) {
    const clean = redact({ summary: `upstream echoed ${shaped}` });
    assert.ok(!clean.includes(shaped.replace("Bearer ", "").replace("api_key=", "")), `redact missed ${shaped}`);
    assert.match(clean, /\[redacted\]/);
  }
  assert.equal(new ProviderNotConfiguredError().code, "PROVIDER_NOT_CONFIGURED");
});
