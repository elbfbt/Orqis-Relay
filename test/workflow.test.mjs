// Workflow DAG, pure scheduler, state machine and error classification.
import test from "node:test";
import assert from "node:assert/strict";
import { validatePlan, schedule, detectCycle, topologicalOrder, dependenciesSatisfied, CAPS, makeTask } from "../src/domain/workflow.js";
import { transition, canTransition, isTerminal, STATE_ALIASES } from "../src/domain/agent-state.js";
import { classifyError, IllegalTransitionError, PlanValidationError } from "../src/domain/errors.js";

const plan3 = () => [makeTask("a"), makeTask("b"), makeTask("c")];
const deps = () => [makeTask("a"), makeTask("b", { needs: ["a"] }), makeTask("c", { needs: ["a", "b"] })];

test("plan validation rejects cycles, unknown dependencies and self-dependencies", () => {
  assert.deepEqual(validatePlan(plan3()).map((t) => t.id), ["a", "b", "c"]);
  assert.throws(() => validatePlan([makeTask("a", { needs: ["b"] }), makeTask("b", { needs: ["a"] })]), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a", { needs: ["ghost"] })]), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a", { needs: ["a"] })]), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a"), makeTask("a")]), PlanValidationError);
  assert.equal(detectCycle(deps()).length, 0);
  assert.deepEqual(topologicalOrder(deps()), ["a", "b", "c"]);
});

test("plan caps: 8 tasks, known skills/tools, retry cap", () => {
  assert.throws(() => validatePlan(Array.from({ length: 9 }, (_, i) => makeTask("t" + i))), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a", { skills: ["unknown-skill"] })]), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a", { tools: ["unknown-tool"] })]), PlanValidationError);
  assert.throws(() => validatePlan([makeTask("a", { maxRetries: 99 })]), PlanValidationError);
  assert.equal(CAPS.maxTasks, 8);
  assert.equal(CAPS.maxConcurrency, 3);
});

test("scheduler starts independent tasks concurrently up to the cap", () => {
  const tasks = Array.from({ length: 5 }, (_, i) => makeTask("t" + i));
  const s = schedule(tasks);
  assert.deepEqual(s.start, ["t0", "t1", "t2"]);
  assert.equal(s.start.length, CAPS.maxConcurrency);
  assert.deepEqual(s.waitingQuota, ["t3", "t4"]);
  assert.equal(s.terminal, false);
  assert.equal(s.status, "RUNNING");
});

test("dependencies never start early; a dependency must be PASSED", () => {
  const tasks = deps();
  assert.deepEqual(schedule(tasks).start, ["a"]);
  assert.deepEqual(schedule(tasks).waitingOnDependencies, ["b", "c"]);
  tasks[0].state = "RUNNING";
  assert.deepEqual(schedule(tasks).start, []);
  tasks[0].state = "FAILED";
  assert.equal(dependenciesSatisfied(tasks[1], tasks), false);
  assert.deepEqual(schedule(tasks).start, []);
  tasks[0].state = "PASSED";
  assert.equal(dependenciesSatisfied(tasks[1], tasks), true);
  assert.deepEqual(schedule(tasks).start, ["b"]);
});

test("quota exhaustion queues instead of starting, and terminal state is computed by code", () => {
  const tasks = plan3();
  const s = schedule(tasks, { quotaAvailable: false });
  assert.deepEqual(s.start, []);
  assert.deepEqual(s.waitingQuota, ["a", "b", "c"]);
  for (const t of tasks) t.state = "PASSED";
  assert.equal(schedule(tasks).terminal, true);
  assert.equal(schedule(tasks).status, "COMPLETED");
  tasks[2].state = "UNRESOLVED";
  assert.equal(schedule(tasks).status, "COMPLETED_WITH_GAPS");
  tasks[2].state = "CANCELLED";
  assert.equal(schedule(tasks).status, "CANCELLED");
});

test("legal and illegal agent state transitions", () => {
  assert.equal(transition("QUEUED", "RUNNING"), "RUNNING");
  assert.equal(transition("RUNNING", "VALIDATING"), "VALIDATING");
  assert.equal(transition("VALIDATING", "RETRYING"), "RETRYING");
  assert.equal(transition("RETRYING", "RUNNING"), "RUNNING");
  assert.equal(transition("VALIDATING", "COMPLETED"), "COMPLETED");
  assert.throws(() => transition("COMPLETED", "RUNNING"), IllegalTransitionError);
  assert.throws(() => transition("QUEUED", "COMPLETED"), IllegalTransitionError);
  assert.throws(() => transition("QUEUED", "NOT_A_STATE"), IllegalTransitionError);
  assert.equal(canTransition("FAILED", "RETRYING"), true);
  assert.equal(isTerminal("PASSED"), true);
  assert.equal(isTerminal("RUNNING"), false);
  assert.equal(STATE_ALIASES.VALIDATING, "CHECKING");
  assert.equal(STATE_ALIASES.PASSED, "COMPLETED");
});

test("errors are classified for controlled retries", () => {
  assert.equal(classifyError(new Error("429 rate limit")), "quota-exhausted");
  assert.equal(classifyError(new Error("402 billing required")), "requires-user-action");
  assert.equal(classifyError(new Error("503 upstream")), "retryable");
  assert.equal(classifyError(new Error("bad JSON")), "non-retryable");
});
