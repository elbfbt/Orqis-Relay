// API layer end-to-end (with a fake provider): BYOK -> run -> events -> replay.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { fakeProvider, withFetch } from "./support.mjs";
import { claimsOutput } from "./mocks.mjs";

const env = {
  APP_PASSWORD: "owner-password-test", GUEST_PASSWORD: "friend-password-test",
  SESSION_SECRET: "session-secret-test", GROQ_API_KEY: "OWNER_GROQ_KEY_12345",
};
let ipSeq = 0; // the login limiter is keyed by IP; give each request its own
const req = (path, body, cookie, method) => new Request(`https://example.test${path}`, {
  method: method ?? (body ? "POST" : "GET"),
  headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json", "cf-connecting-ip": `198.51.100.${(ipSeq++ % 200) + 1}` },
  body: body ? JSON.stringify(body) : undefined,
});
const read = async (r) => ({ status: r.status, body: await r.json() });
const login = async (pw) => (await worker.fetch(req("/api/auth/login", { password: pw }), env)).headers.get("set-cookie").split(";")[0];

const plan = () => [
  { id: "a", role: "researcher", goal: "Research a", needs: [], skills: [], tools: [], require: ["tuition"], maxRetries: 1, state: "PENDING", attempts: 0 },
  { id: "b", role: "researcher", goal: "Research b", needs: [], skills: [], tools: [], require: ["tuition"], maxRetries: 1, state: "PENDING", attempts: 0 },
];

test("health and session never expose credentials and show $0.00", async () => {
  const cookie = await login(env.GUEST_PASSWORD);
  const h = await read(await worker.fetch(req("/api/health", null, cookie), env));
  assert.equal(h.status, 200);
  assert.equal(h.body.zeroCostMode, true);
  assert.equal(h.body.infrastructure, "cloudflare");
  assert.equal(h.body.costDisplay.infrastructureSpend, "$0.00");
  assert.ok(!JSON.stringify(h.body).includes("OWNER_GROQ_KEY_12345"));
  const s = await read(await worker.fetch(req("/api/auth/session", null, cookie), env));
  assert.equal(s.body.costPolicy.queueWhenExhausted, true);
});

test("provider config round-trip returns metadata only", async () => {
  const cookie = await login(env.GUEST_PASSWORD);
  const add = await read(await worker.fetch(req("/api/providers", { provider: "groq", apiKey: "FRIEND_KEY_abcdefgh" }, cookie), env));
  assert.equal(add.status, 200);
  assert.equal(add.body.scope, "session");
  assert.equal(add.body.credentialLabel, "Your API key");
  assert.ok(!JSON.stringify(add.body).includes("FRIEND_KEY_abcdefgh"));
  const list = await read(await worker.fetch(req("/api/providers", null, cookie), env));
  assert.deepEqual(list.body.providers.map((p) => p.provider), ["groq"]);
  const removed = await read(await worker.fetch(req("/api/providers/groq", null, cookie, "DELETE"), env));
  assert.equal(removed.body.ok, true);
});

test("a run uses the friend's own key, stores events, and replays them by seq", async () => {
  const cookie = await login(env.GUEST_PASSWORD);
  await worker.fetch(req("/api/providers", { provider: "groq", apiKey: "FRIEND_KEY_abcdefgh" }, cookie), env);
  const provider = fakeProvider({ content: ({ last }) => {
    const ctx = JSON.parse(last);
    return ctx.claims !== undefined ? "Synthesized answer" : claimsOutput(ctx.require ?? []);
  } });
  let created, events, run;
  await withFetch(provider, async () => {
    created = await read(await worker.fetch(req("/api/runs", { objective: "Compare programs", mode: "manual", plan: plan() }, cookie), env));
    assert.equal(created.status, 200);
    assert.ok(created.body.runId);
    assert.equal(created.body.infrastructureSpend, "$0.00");
    assert.ok(created.body.events.length > 5);
    const id = created.body.runId;
    events = await read(await worker.fetch(req(`/api/events/${id}?afterSeq=3`, null, cookie), env));
    run = await read(await worker.fetch(req(`/api/runs/${id}`, null, cookie), env));
  });
  assert.ok(events.body.events.every((e) => e.seq > 3));
  assert.equal(run.body.objective, "Compare programs");
  assert.ok(run.body.events.every((e) => e.runId === created.body.runId));
  // No search/source subsystem exists yet, so code refuses to confirm a claim
  // and writes the gaps section instead of inventing citations.
  assert.equal(run.body.status, "COMPLETED_WITH_GAPS");
  assert.match(run.body.finalResult, /Couldn't verify/);
  assert.ok(!JSON.stringify(run.body).includes("FRIEND_KEY_abcdefgh"));
  for (const c of provider.seen) assert.equal(c.init.headers.authorization, "Bearer FRIEND_KEY_abcdefgh");
  assert.ok(provider.seen.length >= 2);
});

test("another user cannot read the run or its events", async () => {
  const guestCookie = await login(env.GUEST_PASSWORD);
  await worker.fetch(req("/api/providers", { provider: "groq", apiKey: "FRIEND_KEY_abcdefgh" }, guestCookie), env);
  const provider = fakeProvider({ content: ({ last }) => {
    const ctx = JSON.parse(last);
    return ctx.claims !== undefined ? "Synthesized answer" : claimsOutput(ctx.require ?? []);
  } });
  let id;
  await withFetch(provider, async () => {
    const created = await read(await worker.fetch(req("/api/runs", { objective: "Compare", plan: plan() }, guestCookie), env));
    id = created.body.runId;
  });
  const ownerCookie = await login(env.APP_PASSWORD);
  const stolen = await read(await worker.fetch(req(`/api/runs/${id}`, null, ownerCookie), env));
  assert.equal(stolen.status, 403);
  assert.equal(stolen.body.code, "NOT_AUTHORIZED");
});

test("invalid plan and paid provider are refused by the API", async () => {
  const cookie = await login(env.GUEST_PASSWORD);
  const bad = await read(await worker.fetch(req("/api/runs", { objective: "Compare", plan: [{ id: "a", goal: "x", needs: ["ghost"], require: [] }] }, cookie), env));
  assert.equal(bad.status, 400);
  const paid = await read(await worker.fetch(req("/api/providers", { provider: "paid-provider", apiKey: "SOME_KEY_abcdefgh" }, cookie), env));
  assert.equal(paid.status, 409);
  assert.equal(paid.body.code, "POLICY_VIOLATION");
});
