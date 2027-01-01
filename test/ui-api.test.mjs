// React-facing API endpoints: registry metadata, saved chats, streaming egress.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { fakeProvider, withFetch } from "./support.mjs";
import { createContext } from "../src/api/routes.js";

const env = {
  APP_PASSWORD: "owner-password-test", GUEST_PASSWORD: "friend-password-test",
  SESSION_SECRET: "session-secret-test", GROQ_API_KEY: "GLOBAL_KEY_MUST_BE_IGNORED_12345",
};
// This owner's own key lives in the user-scoped vault, not in env.
const USER_KEY = "OWNER_BYOK_GROQ_12345";
await createContext(env).vault.put({ userId: "owner", provider: "groq", key: USER_KEY });
let ipSeq = 0;
const req = (path, body, cookie, method) => new Request(`https://example.test${path}`, {
  method: method ?? (body ? "POST" : "GET"),
  headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json", "cf-connecting-ip": `203.0.113.${(ipSeq++ % 200) + 1}` },
  body: body ? JSON.stringify(body) : undefined,
});
const owner = (path, body, method) => new Request(`https://example.test${path}`, {
  method: method ?? (body ? "POST" : "GET"),
  headers: { "x-app-password": env.APP_PASSWORD, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
});
const read = async (r) => ({ status: r.status, body: await r.json() });
const login = async (pw) => (await worker.fetch(req("/api/auth/login", { password: pw }), env)).headers.get("set-cookie").split(";")[0];

test("/api/registry exposes capabilities, privacy and freshness, but no key", async () => {
  const r = await read(await worker.fetch(owner("/api/registry"), env));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.models.map((m) => m.id), ["oss120", "qwen", "oss20"]);
  assert.equal(r.body.models.find((m) => m.id === "qwen").vision, true);
  assert.equal(r.body.dateChecked, "2027-01-01");
  assert.ok(!JSON.stringify(r.body).includes("GLOBAL_KEY_MUST_BE_IGNORED_12345"));
  assert.ok(!JSON.stringify(r.body).includes(USER_KEY));
  const cookie = await login(env.GUEST_PASSWORD);
  await worker.fetch(req("/api/providers", { provider: "openrouter", apiKey: "FRIEND_OR_KEY_abcdefgh" }, cookie), env);
  const guest = await read(await worker.fetch(req("/api/registry", null, cookie), env));
  assert.deepEqual(guest.body.models.map((m) => m.provider), ["openrouter"]);
});

test("saved chats are user-scoped and can be removed", async () => {
  const ownerChat = await read(await worker.fetch(owner("/api/chats", { title: "Owner chat", messages: [{ role: "user", content: "hello" }] }), env));
  assert.equal(ownerChat.status, 200);
  assert.equal(ownerChat.body.title, "Owner chat");
  const list = await read(await worker.fetch(owner("/api/chats"), env));
  assert.equal(list.body.chats.length, 1);
  const cookie = await login(env.GUEST_PASSWORD);
  const guestList = await read(await worker.fetch(req("/api/chats", null, cookie), env));
  assert.equal(guestList.body.chats.length, 0);
  const forbidden = await read(await worker.fetch(req(`/api/chats/${ownerChat.body.id}`, null, cookie, "DELETE"), env));
  assert.equal(forbidden.status, 403);
  const removed = await read(await worker.fetch(owner(`/api/chats/${ownerChat.body.id}`, null, "DELETE"), env));
  assert.equal(removed.body.ok, true);
});

test("/api/chat/stream streams only the chosen free model and hides thinking", async () => {
  const calls = [];
  const upstream = new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"<think>private</think>Visible"}}]}\n\n'));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
  const providerFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return new Response(upstream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const original = globalThis.fetch;
  globalThis.fetch = providerFetch;
  try {
    const res = await worker.fetch(owner("/api/chat/stream", { messages: [{ role: "user", content: "hi" }], ids: ["qwen"], effort: "high" }), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /"delta":"Visible"/);
    assert.ok(!text.includes("private"));
    assert.match(text, /"done":true/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.model, "qwen/qwen3.8-27b");
    assert.equal(calls[0].body.reasoning_effort, "high");
    assert.equal(calls[0].headers.authorization, `Bearer ${USER_KEY}`);
  } finally { globalThis.fetch = original; }
});

test("/api/chat/stream refuses an unconfigured or unregistered model", async () => {
  const provider = fakeProvider();
  await withFetch(provider, async () => {
    const bad = await read(await worker.fetch(owner("/api/chat/stream", { messages: [{ role: "user", content: "hi" }], ids: ["gemini"] }), env));
    assert.equal(bad.status, 400);
    assert.equal(provider.seen.length, 0);
  });
});
