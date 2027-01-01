// DAG validation + a *pure* scheduler. No I/O here: alarms/DOs drive it later.
/** @typedef {import('./types').Task} Task */
import { PlanValidationError } from "./errors.js";

export const CAPS = { maxTasks: 8, maxConcurrency: 3, maxAttempts: 3, maxCalls: 60, maxRunMs: 30 * 60 * 1000 };
export const ALLOWED_TOOLS = ["web-search", "url-fetch", "file-read", "pdf-read", "calculator", "data-processing", "python", "browser"];
export const ALLOWED_SKILLS = ["web-research", "academic-research", "fact-checking", "critical-review", "report-writing"];

/**
 * @param {Task[]} tasks
 * @param {{ maxTasks?: number, knownSkills?: string[], knownTools?: string[] }} [opts]
 * @returns {Task[]}
 */
export function validatePlan(tasks, opts = {}) {
  if (!Array.isArray(tasks) || !tasks.length) throw new PlanValidationError("Plan needs at least one task");
  if (tasks.length > (opts.maxTasks ?? CAPS.maxTasks)) throw new PlanValidationError(`Plan exceeds ${opts.maxTasks ?? CAPS.maxTasks} tasks`);
  const ids = new Set();
  for (const t of tasks) {
    if (ids.has(t.id)) throw new PlanValidationError(`Duplicate task id: ${t.id}`);
    ids.add(t.id);
    if (!t.goal || typeof t.goal !== "string") throw new PlanValidationError(`Task ${t.id} needs a goal`);
    if ((t.maxRetries ?? 0) > CAPS.maxAttempts - 1) throw new PlanValidationError(`Task ${t.id} exceeds the retry cap`);
    for (const dep of t.needs ?? []) {
      if (!tasks.some((x) => x.id === dep)) throw new PlanValidationError(`Unknown dependency ${dep} in ${t.id}`);
      if (dep === t.id) throw new PlanValidationError(`Task ${t.id} depends on itself`);
    }
    for (const skill of t.skills ?? []) if (!(opts.knownSkills ?? ALLOWED_SKILLS).includes(skill)) throw new PlanValidationError(`Unknown skill ${skill}`);
    for (const tool of t.tools ?? []) if (!(opts.knownTools ?? ALLOWED_TOOLS).includes(tool)) throw new PlanValidationError(`Unknown tool ${tool}`);
  }
  if (detectCycle(tasks).length) throw new PlanValidationError("Plan contains a dependency cycle");
  return tasks.map((t) => ({ ...t, needs: t.needs ?? [], skills: t.skills ?? [], tools: t.tools ?? [], require: t.require ?? [], attempts: t.attempts ?? 0 }));
}

/** @param {Task[]} tasks @returns {string[]} ids in a cycle (empty when acyclic) */
export function detectCycle(tasks) {
  /** @type {Record<string, string[]>} */
  const graph = Object.fromEntries(tasks.map((t) => [t.id, t.needs ?? []]));
  /** @type {Record<string, 0|1|2>} */
  const mark = {};
  /** @type {string[]} */
  const cycle = [];
  const visit = (/** @type {string} */ id, /** @type {string[]} */ stack) => {
    if (mark[id] === 2) return;
    if (mark[id] === 1) { cycle.push(...stack.slice(stack.indexOf(id)), id); return; }
    mark[id] = 1;
    for (const dep of graph[id] ?? []) visit(dep, [...stack, id]);
    mark[id] = 2;
  };
  for (const id of Object.keys(graph)) if (!mark[id]) visit(id, []);
  return cycle;
}

/** @param {Task[]} tasks */
export function topologicalOrder(tasks) {
  /** @type {string[]} */
  const out = [];
  const done = new Set();
  let left = [...tasks];
  while (left.length) {
    const ready = left.filter((t) => (t.needs ?? []).every((d) => done.has(d)));
    if (!ready.length) break;
    for (const t of ready) { out.push(t.id); done.add(t.id); }
    left = left.filter((t) => !done.has(t.id));
  }
  return out;
}

/** A dependency only unblocks a task when it PASSED (code decides, not the model). */
export function dependenciesSatisfied(task, tasks) {
  return (task.needs ?? []).every((dep) => {
    const d = tasks.find((x) => x.id === dep);
    return !!d && (d.state === "PASSED" || d.state === "COMPLETED");
  });
}

/**
 * Pure scheduler: returns which task ids may start, which must wait for quota,
 * and whether the workflow has reached a terminal state.
 * @param {Task[]} tasks
 * @param {{ maxConcurrency?: number, quotaAvailable?: boolean, paused?: boolean }} [opts]
 */
export function schedule(tasks, opts = {}) {
  const running = tasks.filter((t) => ["RUNNING", "CHECKING", "VERIFYING", "VALIDATING"].includes(t.state));
  const slots = Math.max(0, (opts.maxConcurrency ?? CAPS.maxConcurrency) - running.length);
  const eligible = tasks.filter((t) => ["PENDING", "READY", "QUEUED"].includes(t.state)).filter((t) => dependenciesSatisfied(t, tasks));
  const waitingQuota = [];
  /** @type {string[]} */
  const start = [];
  if (!opts.paused && opts.quotaAvailable !== false) {
    for (const t of eligible) {
      if (start.length < slots) start.push(t.id);
      else waitingQuota.push(t.id);
    }
  } else {
    waitingQuota.push(...eligible.map((t) => t.id));
  }
  const terminal = tasks.every((t) => ["PASSED", "COMPLETED", "UNRESOLVED", "FAILED", "CANCELLED", "BLOCKED"].includes(t.state));
  const anyGaps = tasks.some((t) => ["UNRESOLVED", "FAILED", "BLOCKED"].includes(t.state));
  const anyCancelled = tasks.some((t) => t.state === "CANCELLED");
  return {
    start,
    waitingQuota,
    waitingOnDependencies: tasks.filter((t) => ["PENDING", "READY", "QUEUED"].includes(t.state) && !dependenciesSatisfied(t, tasks)).map((t) => t.id),
    terminal,
    status: anyCancelled ? "CANCELLED" : terminal ? (anyGaps ? "COMPLETED_WITH_GAPS" : "COMPLETED") : "RUNNING",
  };
}

/** @param {string} id @param {Partial<Task>} [extra] */
export const makeTask = (id, extra = {}) => (/** @type {Task} */ ({
  id, role: "researcher", goal: id, needs: [], skills: [], tools: [], require: [], maxRetries: 2,
  state: "PENDING", attempts: 0, ...extra,
}));
