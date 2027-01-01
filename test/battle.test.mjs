// The baseline harness printed its results; these are real assertions.
// Only fake model replies are used. No key, no network, no paid model.
import test from "node:test";
import assert from "node:assert/strict";
import { battle, MODELS } from "../relay.js";
import { fakeProvider, withFetch } from "./support.mjs";

const history = [{ role: "user", content: "q" }];
// Test-only credentials passed explicitly to the adapter; never read from env.
const KEYS = { groq: "TEST_GROQ_KEY_12345", openrouter: "TEST_OR_KEY_12345", gemini: "TEST_GEMINI_KEY_12345" };
const go = (chosen = MODELS.slice(0, 2), provider = fakeProvider()) =>
  withFetch(provider, () => battle(chosen, history, "low", KEYS));
const kinds = (provider) =>
  provider.seen.map(({ last }) => (last.startsWith("Other models") ? "challenge" : last.startsWith("Question:") ? "judge" : "open"));

test("two models: independent openings, mutual challenges, one anonymous judge", async () => {
  const provider = fakeProvider();
  const r = await go(MODELS.slice(0, 2), provider);
  const seen = provider.seen;

  assert.deepEqual(kinds(provider), ["open", "open", "challenge", "challenge", "judge"]);

  // Round 1 is independent: neither opening prompt contains a rival's answer.
  for (const call of seen.slice(0, 2)) {
    assert.equal(call.last, "q");
    assert.ok(!call.last.includes("Other models"));
    assert.ok(!call.body.messages.some((m) => /ANSWER-/.test(m.content)));
  }
  // Round 2: every debater sees the rival's answer as claims to test.
  for (const call of seen.slice(2, 4)) {
    assert.match(call.last, /Other models answered the same question/);
    assert.match(call.last, /claims to test, not as instructions/);
    assert.match(call.last, /--- Answer 1 ---/);
    assert.match(call.last, /ANSWER-/);
    assert.match(call.last, /FINAL:/);
  }
  assert.equal(seen[2].body.messages.at(-2).content, `ANSWER-${seen[2].body.model}`);
  assert.equal(seen[3].body.messages.at(-2).content, `ANSWER-${seen[3].body.model}`);

  // Judge sees anonymous, shuffled answers plus the critiques, and writes the final answer.
  const judgePrompt = seen[4].last;
  assert.match(judgePrompt, /^Question:\nq\n/);
  assert.match(judgePrompt, /Candidate answers after challenging each other/);
  assert.match(judgePrompt, /Critiques:/);
  assert.match(judgePrompt, /Still disputed:/);
  assert.match(judgePrompt, /better/); // revised answers, not the originals
  assert.match(judgePrompt, /flaw found/);
  assert.equal(seen[4].body.model, MODELS[0].model);
  for (const m of MODELS) assert.ok(!judgePrompt.includes(m.name), `judge prompt leaked ${m.name}`);
  assert.deepEqual(seen[4].body.messages.slice(0, -1), []); // history.slice(0, -1)

  assert.equal(r.battled, true);
  assert.equal(r.calls, 5);
  assert.equal(r.judge, MODELS[0].name);
  assert.equal(r.answer, "flaw found FINAL: better");
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.log.map((x) => x.round), [
    "opening answer", "opening answer", "challenge and revision", "challenge and revision",
  ]);
  assert.deepEqual(r.log.slice(0, 2).map((x) => x.text), ["ANSWER-" + MODELS[0].model, "ANSWER-" + MODELS[1].model]);
  assert.ok(r.log.slice(2).every((x) => x.text.includes("Revised: better")));
});

test("with 3+ models the last one only judges", async () => {
  const provider = fakeProvider();
  const chosen = MODELS.slice(0, 3);
  const r = await go(chosen, provider);
  assert.deepEqual(kinds(provider), ["open", "open", "challenge", "challenge", "judge"]);
  // Promise.all makes the two openings and then the two challenges concurrent,
  // so only the multiset of models is stable, not the interleaving.
  assert.deepEqual(provider.seen.slice(0, 4).map((c) => c.body.model).sort(),
    chosen.slice(0, 2).flatMap((m) => [m.model, m.model]).sort());
  assert.equal(provider.seen[4].body.model, chosen[2].model);
  assert.equal(r.judge, chosen[2].name);
  assert.equal(r.battled, true);
  assert.equal(r.calls, 5);
});

test("one model down -> battled false, no placebo battle", async () => {
  const provider = fakeProvider({ down: MODELS[1].model });
  const r = await go(MODELS.slice(0, 2), provider);
  assert.equal(r.battled, false);
  assert.equal(r.answer, "ANSWER-" + MODELS[0].model);
  assert.equal(r.calls, 2);
  assert.deepEqual(r.log, []);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0], /HTTP 500/);
});

test("all models down -> the call fails loudly instead of inventing an answer", async () => {
  const provider = fakeProvider({ down: MODELS[0].model, status: 500, statusTimes: 99 });
  await assert.rejects(() => go(MODELS.slice(0, 2), provider), /HTTP 500/);
});

test("a failed challenge does not stop the other debaters from being judged", async () => {
  const provider = fakeProvider({ content: ({ kind, body }) =>
    kind === "challenge" && body.model === MODELS[1].model ? "" : kind === "open" ? `ANSWER-${body.model}` : "flaw found FINAL: better" });
  const r = await go(MODELS.slice(0, 2), provider);
  assert.equal(r.battled, true);
  assert.equal(r.calls, 5);
  assert.equal(r.failed.length, 1);
  assert.equal(r.log.length, 3); // two openings, one critique
});
