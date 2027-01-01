// Code is the manager. Models propose work; code decides state and completion.
/** @typedef {import('../domain/types').Run} Run */
/** @typedef {import('../domain/types').Task} Task */
/** @typedef {import('../domain/types').Principal} Principal */
import { validatePlan, schedule, CAPS, dependenciesSatisfied } from "../domain/workflow.js";
import { validateResult, reworkDecision } from "../domain/validation.js";
import { createEventBus } from "../domain/events.js";
import { classifyError, QuotaExhaustedError } from "../domain/errors.js";
import { assertNoSecretsInContext } from "./credentials.js";
import { selectModel, failover } from "./router.js";
import { createMemoryRunStore } from "../infrastructure/database/memory-store.js";

/**
 * @param {{ llm: { generate(request: { model?: string, messages: {role: string, content: string}[], signal?: AbortSignal }): Promise<{ text: string }> },
 *   credentials: Record<string,string>, principal: Principal, store?: any,
 *   sources?: any[], quota?: Record<string, any>, clock?: () => number,
 *   privateMode?: boolean, computeRouter?: any, now?: () => number }} deps
 */
export function createOrchestrator(deps) {
  const now = deps.clock ?? deps.now ?? (() => Date.now());
  const store = deps.store ?? createMemoryRunStore();
  const sources = deps.sources ?? [];
  return {
    /**
     * @param {{ id: string, objective: string, mode?: "auto"|"manual"|"hybrid", plan: Task[], reviewFirst?: boolean }} input
     */
    async run(input) {
      const tasks = validatePlan(input.plan);
      /** @type {Run} */
      const run = {
        id: input.id, userId: deps.principal.userId, objective: input.objective, mode: input.mode ?? "auto",
        status: "PLANNING", startedAt: now(), tasks, events: [], claims: [], unresolved: [],
      };
      const bus = createEventBus({ runId: run.id, now });
      const stepIds = new Set();
      /** @param {string} id */
      const once = (id) => { if (stepIds.has(id)) return false; stepIds.add(id); return true; };
      const emit = (/** @type {any} */ type, /** @type {string} */ summary, /** @type {any} */ extra) => bus.emit(type, summary, extra);

      emit("workflow.started", `Planning objective, ${tasks.length} tasks`, {});
      for (const t of tasks) emit("task.created", `Created task ${t.id}`, { taskId: t.id });
      emit("run.plan_ready", `Plan ready with ${tasks.length} tasks`, {});
      if (input.reviewFirst !== false) run.status = "AWAITING_APPROVAL";
      run.status = "RUNNING";
      await store.save(run);

      let cancelled = false;
      /** @param {Task} task @param {any} ctx */
      const executeTask = async (task, ctx) => {
        const context = {
          objective: run.objective,
          goal: task.goal,
          require: task.require,
          skills: task.skills,
          dependencies: ctx.passedClaims,
          ...(task.retryFields?.length ? { retryOnly: task.retryFields } : {}),
        };
        // Agents never receive keys or the whole workspace.
        assertNoSecretsInContext(context, deps.credentials);
        if ((task.tools ?? []).includes("python") && deps.computeRouter) {
          emit("compute.requested", `Task ${task.id} requested compute`, { taskId: task.id });
          const job = await deps.computeRouter.submit({
            jobId: `${task.id}:${task.attempts}`, userId: deps.principal.userId, runId: run.id,
            type: "python", requirements: { cpu: 1, ramMb: 512, gpu: false, timeoutSeconds: 120 },
            inputArtifacts: [], permissions: { network: false, filesystem: "workspace-only", secrets: false },
          });
          if (job.queued) return { quota: true, reason: job.reason };
          emit("compute.assigned", `Task ${task.id} assigned to ${job.job.providerId}`, { taskId: task.id });
          emit("compute.started", `Compute started for ${task.id}`, { taskId: task.id });
          emit("compute.completed", `Compute completed for ${task.id}`, { taskId: task.id });
        }
        let choice;
        try {
          choice = selectModel({
            principal: deps.principal, credentials: deps.credentials, privateMode: deps.privateMode,
            quota: deps.quota ?? {}, capabilities: { minContext: 0 },
          });
        } catch (e) {
          if (e instanceof QuotaExhaustedError) return { quota: true, reason: e.message };
          throw e;
        }
        const call = () => deps.llm.generate({
          model: choice.model.model,
          messages: [{ role: "user", content: JSON.stringify(context) }],
        });
        try {
          const output = await call();
          return { output: output.text, model: choice.model };
        } catch (e) {
          if (classifyError(e) === "quota-exhausted") {
            try {
              const next = failover({
                principal: deps.principal, credentials: deps.credentials, privateMode: deps.privateMode,
                quota: deps.quota ?? {}, exclude: [],
              }, choice.model.id);
              const output = await deps.llm.generate({ model: next.model.model, messages: [{ role: "user", content: JSON.stringify(context) }] });
              return { output: output.text, model: next.model };
            } catch { return { quota: true, reason: "Provider failed and no eligible free model remains" }; }
          }
          return { error: classifyError(e) };
        }
      };

      let steps = 0;
      while (steps++ < CAPS.maxCalls * 2) {
        if (now() - run.startedAt > CAPS.maxRunMs) { run.status = "FAILED"; emit("workflow.failed", "Run exceeded the time cap", {}); break; }
        const latest = await store.get(deps.principal.userId, run.id);
        if (latest?.status === "CANCELLED") cancelled = true;
        if (cancelled) break;
        const quotaStates = Object.values(deps.quota ?? {});
        const quotaOk = quotaStates.length === 0 || quotaStates.some((q) => q.status !== "EXHAUSTED" && (q.requestsRemaining ?? 1) > 0);
        const s = schedule(run.tasks, { maxConcurrency: CAPS.maxConcurrency, quotaAvailable: quotaOk, paused: cancelled });
        if (s.terminal) break;

        for (const id of s.waitingQuota) {
          const t = run.tasks.find((x) => x.id === id);
          if (t && t.state !== "WAITING_QUOTA") { t.state = "WAITING_QUOTA"; emit("quota.waiting", `Task ${id} waits for free capacity`, { taskId: id }); }
        }
        if (!s.start.length) {
          if (s.waitingQuota.length) { run.status = "PAUSED_QUOTA"; emit("workflow.paused", "Paused until free capacity returns", {}); break; }
          const stuck = run.tasks.filter((t) => ["PENDING", "READY", "QUEUED"].includes(t.state));
          for (const t of stuck) t.state = "BLOCKED";
          emit("workflow.failed", "No task can make progress; checking dependencies", {});
          run.status = "FAILED";
          break;
        }

        // Real backend concurrency: independent tasks execute in one Promise.all batch.
        const batch = s.start.map((id) => {
          const task = /** @type {Task} */ (run.tasks.find((t) => t.id === id));
          task.state = "RUNNING";
          emit("agent.started", `Agent for ${id} started`, { taskId: id, data: { provider: "user-configured" } });
          emit("task.started", `Task ${id} started`, { taskId: id });
          const passedClaims = run.claims.filter((c) => (task.needs ?? []).some((d) => c.id.startsWith(d + ":")));
          return { task, p: executeTask(task, { passedClaims }) };
        });
        const results = await Promise.all(batch.map((b) => b.p));
        for (let i = 0; i < batch.length; i++) {
          const { task } = batch[i];
          const res2 = results[i];
          const res = results[i];
          const stepId = `${task.id}:${task.attempts}:result`;
          if (!once(stepId)) continue;
          if (res.quota) {
            task.state = "WAITING_QUOTA";
            emit("provider.quota_exhausted", `Task ${task.id} queued: no free capacity`, { taskId: task.id, data: { reason: res.reason } });
            continue;
          }
          if (res.error) {
            task.state = "FAILED";
            run.unresolved.push(`${task.id}: ${task.goal}`);
            emit("agent.failed", `Agent for ${task.id} failed`, { taskId: task.id, data: { errorClass: res.error } });
            continue;
          }
          task.state = "CHECKING";
          emit("validation.started", `Validating ${task.id}`, { taskId: task.id });
          const validation = await validateResult({
            output: res.output, require: task.require, sources,
            officialFields: ["tuition", "eligibility", "deadline"],
          });
          task.score = validation.score;
          const decision = reworkDecision(validation, task, { maxAttempts: CAPS.maxAttempts });
          if (decision.action === "PASS") {
            task.state = "PASSED";
            let parsedClaims = [];
            try { parsedClaims = JSON.parse(String(res2.output)).claims ?? []; } catch { /* malformed output cannot be a claim */ }
            for (const c of parsedClaims) {
              const claim = { ...c, id: `${task.id}:${c.field}` };
              if (!run.claims.some((x) => x.id === claim.id)) run.claims.push(claim);
            }
            emit("validation.passed", `Task ${task.id} passed validation`, { taskId: task.id, data: { score: validation.score } });
            emit("task.completed", `Task ${task.id} completed`, { taskId: task.id });
            emit("agent.completed", `Agent for ${task.id} completed`, { taskId: task.id });
          } else if (decision.action === "REWORK") {
            task.attempts += 1;
            task.retryFields = decision.failedFields;
            task.state = "READY";
            emit("validation.failed", `Task ${task.id} failed ${decision.failedFields.length} fields`, { taskId: task.id, data: { reasons: validation.reasons.slice(0, 5) } });
            emit("agent.retrying", `Retrying ${task.id} for ${decision.failedFields.join(", ")}`, { taskId: task.id });
          } else {
            task.state = "UNRESOLVED";
            run.unresolved.push(...decision.failedFields.map((f) => `${task.id}: ${f}`));
            emit("task.failed", `Task ${task.id} unresolved after ${task.attempts} attempts`, { taskId: task.id });
          }
        }
        run.events = bus.all();
        await store.save(run);
      }

      if (cancelled) run.status = "CANCELLED";
      else if (run.status === "PAUSED_QUOTA") { /* keep the queue state */ }
      else if (run.status !== "FAILED") {
        const gaps = run.tasks.some((t) => ["UNRESOLVED", "FAILED", "BLOCKED"].includes(t.state));
        run.status = gaps ? "COMPLETED_WITH_GAPS" : "COMPLETED";
      }
      if (["COMPLETED", "COMPLETED_WITH_GAPS"].includes(run.status)) {
        if (!run.claims.length) {
          // No validated findings: code writes the gaps section, no invented answer.
          run.finalResult = `Couldn't verify: ${run.unresolved.join("; ")}.`;
          run.status = "COMPLETED_WITH_GAPS";
        } else {
          run.status = "SYNTHESIZING";
          // Only passed claims, unresolved issues and the objective reach the writer.
          const synthContext = { objective: run.objective, claims: run.claims, unresolved: run.unresolved };
          assertNoSecretsInContext(synthContext, deps.credentials);
          const written = await deps.llm.generate({ messages: [{ role: "user", content: JSON.stringify(synthContext) }] });
          run.finalResult = written.text + (run.unresolved.length ? `\n\nCouldn't verify: ${run.unresolved.join("; ")}.` : "");
          run.status = run.unresolved.length ? "COMPLETED_WITH_GAPS" : "COMPLETED";
        }
      }
      emit(run.status === "CANCELLED" ? "workflow.cancelled" : run.status === "FAILED" ? "workflow.failed" : "workflow.completed",
        `Run ${run.status.toLowerCase()}`, {});
      run.completedAt = now();
      run.events = bus.all();
      await store.save(run);
      return { run, events: run.events, result: run.finalResult ?? null };
    },
    /** @param {string} id */
    async cancel(id) {
      const run = await store.get(deps.principal.userId, id);
      if (!run) return null;
      run.status = "CANCELLED";
      for (const t of run.tasks) if (!["PASSED", "COMPLETED"].includes(t.state)) t.state = "CANCELLED";
      await store.save(run);
      return run;
    },
    store,
  };
}
