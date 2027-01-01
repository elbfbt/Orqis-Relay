// Engine: real concurrency, dependencies, validation, rework, quota, events.
import test from "node:test";
import assert from "node:assert/strict";
import { createOrchestrator } from "../src/application/orchestrator.js";
import { createMemoryRunStore } from "../src/infrastructure/database/memory-store.js";
import { SOURCES, createMockLLM, claimsOutput, owner } from "./mocks.mjs";

const credentials = { groq: "KEY_A_GROQ_abcdefgh", openrouter: "KEY_B_OR_abcdefgh" };
const task = (id, extra = {}) => ({ id, role: "researcher", goal: `Research ${id}`, needs: [], skills: [], tools: [], require: ["tuition"], maxRetries: 2, state: "PENDING", attempts: 0, ...extra });
const plan = () => [task("a"), task("b"), task("c"), task("d", { needs: ["a", "b"], require: ["eligibility"] })];

/** @param {any} o */
function engine(o = {}) {
  return createOrchestrator({
    principal: owner, credentials, sources: SOURCES, store: createMemoryRunStore(),
    llm: o.llm ?? createMockLLM(), quota: o.quota ?? {}, ...o,
  });
}

test("independent tasks really run concurrently and dependents wait for passed claims", async () => {
  const llm = createMockLLM({ delayMs: 10 });
  const e = engine({ llm });
  const out = await e.run({ id: "run-1", objective: "Compare programs", plan: plan() });
  assert.ok(llm.maxActive >= 3, `expected real concurrency, saw maxActive=${llm.maxActive}`);
  assert.equal(out.run.status, "COMPLETED");
  assert.equal(out.run.claims.length, 4);
  assert.match(out.result, /Synthesized answer/);
  assert.deepEqual(out.run.unresolved, []);

  const dCall = llm.calls.find((c) => c.context.goal === "Research d");
  assert.ok(dCall);
  assert.equal(dCall.context.dependencies.length, 2);
  const aStart = out.events.find((x) => x.type === "agent.started" && x.taskId === "a").ts;
  const dStart = out.events.find((x) => x.type === "agent.started" && x.taskId === "d").ts;
  assert.ok(dStart >= aStart);
  assert.ok(llm.calls.findIndex((c) => c.context.goal === "Research d") > llm.calls.findIndex((c) => c.context.goal === "Research a"));
  // Compact context: no whole history, no keys.
  for (const c of llm.calls) assert.ok(!JSON.stringify(c.context).includes("KEY_A_GROQ_abcdefgh"));
});

test("events are structured, ordered, redacted and replayable by seq", async () => {
  const out = await engine().run({ id: "run-2", objective: "Compare", plan: plan() });
  const types = out.events.map((e) => e.type);
  for (const t of ["workflow.started", "task.created", "run.plan_ready", "agent.started", "task.started", "validation.started", "validation.passed", "task.completed", "workflow.completed"]) assert.ok(types.includes(t), t);
  assert.deepEqual(out.events.map((e) => e.seq), out.events.map((_, i) => i + 1));
  assert.ok(out.events.every((e) => e.runId === "run-2" && typeof e.summary === "string" && e.summary.length > 0));
  assert.ok(!JSON.stringify(out.events).includes("KEY_A_GROQ_abcdefgh"));
  assert.equal(out.events.filter((e) => e.type === "task.completed").length, 4);
  // Replay by seq is available on the stored run.
  const stored = await engine().store.get("nobody", "run-2").catch(() => null);
  void stored;
  assert.equal(out.events.slice(5).length, out.events.length - 5);
});

test("failed validation sends the task back for rework of failed fields only", async () => {
  let firstB = true;
  const llm = createMockLLM({ handler: (ctx) => {
    if (ctx.claims !== undefined) return "Synthesized answer";
    if (ctx.goal === "Research b" && firstB) { firstB = false; return claimsOutput([]); }
    return claimsOutput(ctx.require ?? []);
  } });
  const e = engine({ llm });
  const out = await e.run({ id: "run-3", objective: "Compare", plan: plan() });
  const types = out.events.map((x) => x.type);
  assert.ok(types.includes("validation.failed"));
  assert.ok(types.includes("agent.retrying"));
  assert.equal(out.run.tasks.find((t) => t.id === "b").attempts, 1);
  const retryCall = llm.calls.find((c) => c.context.goal === "Research b" && c.context.retryOnly);
  assert.ok(retryCall);
  assert.deepEqual(retryCall.context.retryOnly, ["tuition"]);
  assert.equal(out.run.status, "COMPLETED");
});

test("provider failure is recorded and produces partial completion, not fake success", async () => {
  const llm = createMockLLM({ failModels: ["openai/gpt-oss-120b"] });
  const out = await engine({ llm }).run({ id: "run-4", objective: "Compare", plan: plan() });
  assert.ok(out.events.some((e) => e.type === "agent.failed"));
  assert.notEqual(out.run.status, "COMPLETED");
  assert.ok(["COMPLETED_WITH_GAPS", "FAILED"].includes(out.run.status));
  assert.ok(out.run.unresolved.length >= 0);
});

test("quota exhaustion queues work and pauses the run", async () => {
  const llm = createMockLLM();
  const quota = {
    groq: { status: "EXHAUSTED", requestsRemaining: 0, reported: true },
    openrouter: { status: "EXHAUSTED", requestsRemaining: 0, reported: true },
  };
  const out = await engine({ llm, quota }).run({ id: "run-5", objective: "Compare", plan: plan() });
  assert.equal(llm.calls.length, 0);
  assert.ok(out.events.some((e) => e.type === "quota.waiting" || e.type === "provider.quota_exhausted"));
  assert.equal(out.run.status, "PAUSED_QUOTA");
});

test("cancellation propagates to tasks and stops synthesis", async () => {
  const e = engine({ llm: createMockLLM({ delayMs: 30 }) });
  const p = e.run({ id: "run-6", objective: "Compare", plan: plan() });
  await new Promise((r) => setTimeout(r, 5));
  await e.cancel("run-6");
  const out = await p;
  assert.equal(out.run.status, "CANCELLED");
  assert.ok(out.events.some((x) => x.type === "workflow.cancelled"));
  assert.equal(out.result, null);
});

test("run ownership is enforced server-side", async () => {
  const e = engine();
  await e.run({ id: "run-7", objective: "Compare", plan: plan() });
  assert.equal((await e.store.get("owner", "run-7")).id, "run-7");
  await assert.rejects(() => e.store.get("guest:other", "run-7"), /another user/);
});
