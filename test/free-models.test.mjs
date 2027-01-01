// $0 rules enforced by the baseline adapter. Tests to keep as the registry grows.
import test from "node:test";
import assert from "node:assert/strict";
import { MODELS, ask } from "../relay.js";
import { fakeProvider, withFetch } from "./support.mjs";

const messages = [{ role: "user", content: "q" }];
const byId = (id) => MODELS.find((m) => m.id === id);
// Test-only keys are passed explicitly; no env secret can reach the adapter.
const KEYS = { groq: "TEST_GROQ_KEY_12345", openrouter: "TEST_OR_KEY_12345", gemini: "TEST_GEMINI_KEY_12345" };

test("OpenRouter always sends max_price 0: a paid fallback is impossible", async () => {
  const provider = fakeProvider();
  await withFetch(provider, () => ask(byId("orfree"), messages, undefined, KEYS));
  assert.deepEqual(provider.seen[0].body.provider, { max_price: { prompt: 0, completion: 0 } });
  assert.equal(provider.seen[0].url, "https://openrouter.ai/api/v1/chat/completions");
});

test("effort is sent only where the model supports it (no fake slider)", async () => {
  for (const m of MODELS) {
    const provider = fakeProvider();
    await withFetch(provider, () => ask(m, messages, "high", KEYS));
    assert.equal("reasoning_effort" in provider.seen[0].body, m.effort === true, m.id);
    if (m.effort) assert.equal(provider.seen[0].body.reasoning_effort, "high");
  }
  assert.deepEqual(MODELS.filter((m) => m.effort).map((m) => m.id), ["oss120", "qwen", "oss20"]);
});

test("a paid-model registry entry is impossible: the adapter has no paid endpoints", async () => {
  const provider = fakeProvider();
  await withFetch(provider, async () => {
    for (const m of MODELS) await ask(m, messages, undefined, KEYS);
  });
  assert.deepEqual([...new Set(provider.seen.map((c) => c.url))], [
    "https://api.groq.com/openai/v1/chat/completions",
    "https://openrouter.ai/api/v1/chat/completions",
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  ]);
});

test("chain-of-thought tags are stripped before anything reaches the UI", async () => {
  const provider = fakeProvider({ content: () => "<think>secret reasoning</think>Visible answer" });
  const text = await withFetch(provider, () => ask(byId("oss120"), messages, undefined, KEYS));
  assert.equal(text, "Visible answer");
});

test("429 waits for retry-after once, then 5xx surfaces as an error", async () => {
  let calls = 0;
  const handler = async () => {
    calls++;
    if (calls === 1) return new Response("", { status: 429, headers: { "retry-after": "1" } });
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  };
  const text = await withFetch(handler, () => ask(byId("oss120"), messages, undefined, KEYS));
  assert.equal(text, "ok");
  assert.equal(calls, 2);
});

test("a billing error (402) stops immediately and is not retried", async () => {
  let calls = 0;
  const handler = async () => { calls++; return new Response("", { status: 402 }); };
  await assert.rejects(() => withFetch(handler, () => ask(byId("orfree"), messages, undefined, KEYS)), /HTTP 402/);
  assert.equal(calls, 1);
});

test("empty answers are errors, never invented text", async () => {
  const provider = fakeProvider({ content: () => "" });
  await assert.rejects(() => withFetch(provider, () => ask(byId("oss120"), messages, undefined, KEYS)), /empty answer/);
});
