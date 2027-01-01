// Worker request-level tests with a fake provider. No real API, no secret.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { MODELS, available } from "../relay.js";
import { fakeProvider, withFetch } from "./support.mjs";
import { createContext } from "../src/api/routes.js";

const env = {
  APP_PASSWORD: "fake-password-for-tests-only",
  // Accidental global provider secrets: these must never be used for a request.
  GROQ_API_KEY: "fake-groq",
  OPENROUTER_API_KEY: "fake-openrouter",
  GEMINI_API_KEY: "fake-gemini",
};
// Only these user-scoped vault entries may reach a provider in this file.
const KEYS = { groq: "USER_GROQ_KEY_12345", openrouter: "USER_OR_KEY_12345", gemini: "USER_GEMINI_KEY_12345" };
const vault = createContext(env).vault;
const configure = async () => { for (const [provider, key] of Object.entries(KEYS)) await vault.put({ userId: "owner", provider, key }); };
const clear = async () => { for (const provider of Object.keys(KEYS)) await vault.remove("owner", provider); };
await configure();
const request = (path, body, password = env.APP_PASSWORD) =>
  new Request(`https://example.test${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-app-password": password },
    body: body ? JSON.stringify(body) : undefined,
  });
const json = async (r) => ({ status: r.status, data: await r.json() });

test("the page is served without a password and never contains a secret", async () => {
  const r = await worker.fetch(request("/"), env);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Orqis Relay/);
  assert.ok(!html.includes(env.APP_PASSWORD));
  assert.ok(!html.includes("GROQ_API_KEY"));
});

test("API requests are refused without the right password", async () => {
  assert.equal((await json(await worker.fetch(request("/api/models", null, "wrong"), env))).status, 401);
  assert.equal((await json(await worker.fetch(request("/api/models"), { ...env, APP_PASSWORD: "" }))).status, 401);
  assert.equal((await worker.fetch(new Request("https://example.test/nope"), env)).status, 401);
});

test("/api/models lists only models whose key is set, with no secrets", async () => {
  const r = await json(await worker.fetch(request("/api/models"), env));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, MODELS.map(({ id, name, effort }) => effort ? { id, name, effort } : { id, name }));
  assert.ok(!JSON.stringify(r.data).includes("fake-groq"));

  await clear();
  try {
    // Global env keys exist, but no user key -> nothing is selectable.
    const noKeys = await json(await worker.fetch(request("/api/models"), { APP_PASSWORD: env.APP_PASSWORD }));
    assert.deepEqual(noKeys.data, []);
    await vault.put({ userId: "owner", provider: "groq", key: KEYS.groq });
    const groqOnly = await json(await worker.fetch(request("/api/models"), { APP_PASSWORD: env.APP_PASSWORD, GROQ_API_KEY: "x" }));
    assert.deepEqual(groqOnly.data.map((m) => m.id), ["oss120", "qwen", "oss20"]);
  } finally { await configure(); }
});

test("chat sends one request to the first ticked model", async () => {
  const provider = fakeProvider();
  const r = await withFetch(provider, async () => json(await worker.fetch(request("/api/chat", {
    messages: [{ role: "user", content: "hello" }], ids: ["qwen", "oss120"], mode: "chat", effort: "high",
  }), env)));
  assert.equal(r.status, 200);
  // worker.js filters the registry in registry order, so the first ticked model
  // in that order is used (the page's checkboxes are also in that order).
  assert.equal(r.data.answer, "ANSWER-openai/gpt-oss-120b");
  assert.equal(provider.seen.length, 1);
  assert.equal(provider.seen[0].body.model, "openai/gpt-oss-120b");
  assert.equal(provider.seen[0].body.reasoning_effort, "high");
  assert.equal(provider.seen[0].body.max_tokens, 2000);
  assert.ok(!provider.seen[0].body.provider);
  assert.equal(provider.seen[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(provider.seen[0].init.headers.authorization, `Bearer ${KEYS.groq}`);
});

test("battle mode is disabled with a reason when fewer than two models are chosen", async () => {
  const provider = fakeProvider();
  const r = await withFetch(provider, async () => json(await worker.fetch(request("/api/chat", {
    messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "battle", effort: "low",
  }), env)));
  assert.equal(r.status, 502);
  assert.match(r.data.error, /Battle needs two or more models/);
  assert.equal(provider.seen.length, 0); // no fake battle call happened
});

test("battle mode returns whether it ran, the call count and the argument", async () => {
  const provider = fakeProvider();
  const r = await withFetch(provider, async () => json(await worker.fetch(request("/api/chat", {
    messages: [{ role: "user", content: "q" }], ids: ["oss120", "qwen"], mode: "battle", effort: "low",
  }), env)));
  assert.equal(r.status, 200);
  assert.equal(r.data.battled, true);
  assert.equal(r.data.calls, 5);
  assert.equal(r.data.judge, MODELS[0].name);
  assert.equal(provider.seen.length, 5);
  assert.equal(r.data.log.length, 4);
  assert.deepEqual(r.data.failed, []);
});

test("unknown model ids cannot smuggle in an unregistered model", async () => {
  const r = await json(await worker.fetch(request("/api/chat", {
    messages: [{ role: "user", content: "q" }], ids: ["gpt-5-pro", "claude-opus"], mode: "chat",
  }), env));
  assert.equal(r.status, 502);
  assert.match(r.data.error, /Choose a configured free model/);
});

test("a provider error is reported, not hidden", async () => {
  const provider = fakeProvider({ status: 503 });
  const r = await withFetch(provider, async () => json(await worker.fetch(request("/api/chat", {
    messages: [{ role: "user", content: "q" }], ids: ["oss120"], mode: "chat",
  }), env)));
  assert.equal(r.status, 502);
  assert.match(r.data.error, /HTTP 503/);
});

test("only free models can ever be selected", async () => {
  const allowed = [
    "openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b",
    "openrouter/free", "gemini-3.8-flash",
  ];
  assert.deepEqual(MODELS.map((m) => m.model), allowed);
  assert.deepEqual(MODELS.map((m) => m.p), ["groq", "groq", "groq", "openrouter", "gemini"]);
  // Extra keys in env cannot add a paid provider to the registry.
  assert.deepEqual(available({ ...KEYS, OPENAI_API_KEY: "paid", ANTHROPIC_API_KEY: "paid" }), MODELS);
  assert.deepEqual(available({}), []);
  assert.ok(MODELS.every((m) => !/\bpro\b|paid|opus|sonnet|gpt-5/i.test(m.model)));
});
