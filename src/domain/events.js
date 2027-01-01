// Structured, lightweight, replayable events. Summaries are written by code.
/** @typedef {import('./types').OrqisEvent} OrqisEvent */
/** @typedef {import('./types').EventType} EventType */

/** @type {EventType[]} */
export const EVENT_TYPES = [
  "agent.created", "agent.started", "agent.status_changed", "agent.waiting", "agent.completed", "agent.failed", "agent.retrying",
  "task.created", "task.started", "task.completed", "task.failed",
  "tool.started", "tool.completed", "tool.failed",
  "skill.loaded", "skill.denied", "skill.failed",
  "validation.started", "validation.passed", "validation.failed",
  "workflow.started", "workflow.paused", "workflow.completed", "workflow.failed", "workflow.cancelled",
  "provider.quota_warning", "provider.quota_exhausted", "provider.unavailable",
  "compute.requested", "compute.assigned", "compute.started", "compute.completed", "compute.failed",
  "run.plan_ready", "quota.waiting",
];

/** Patterns that must never reach logs, events, errors or the UI. */
const SECRET_PATTERNS = [
  /(sk-[A-Za-z0-9_-]{8,})/g,
  /(gsk_[A-Za-z0-9]{8,})/g,
  /(AIza[A-Za-z0-9_-]{10,})/g,
  /(Bearer\s+)[A-Za-z0-9._-]{8,}/gi,
  /((?:api[_-]?key|authorization|app[_-]?password|token)\s*[:=]\s*)\S+/gi,
];

/** @param {unknown} value */
export function redact(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  // A capture group is a safe prefix ("Bearer ", "api_key=") only when it is
  // shorter than the whole match; the first patterns capture the secret itself.
  for (const re of SECRET_PATTERNS) text = text.replace(re, (m, p1) => (p1 && p1 !== m ? p1 + "[redacted]" : "[redacted]"));
  return text;
}

/** @param {Record<string, unknown>} [data] */
function scrub(data) {
  if (!data) return undefined;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (/key|secret|token|password|credential|authorization/i.test(k)) continue;
    if (typeof v === "string") out[k] = redact(v).slice(0, 500);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 20).map((x) => (typeof x === "string" ? redact(x).slice(0, 200) : typeof x === "number" ? x : "[omitted]"));
    // Never embed objects, artifacts or transcripts in an event.
  }
  return out;
}

/** Creates an in-order event sink with replay by seq. */
export function createEventBus({ runId, now = () => Date.now() } = /** @type {any} */ ({})) {
  /** @type {OrqisEvent[]} */
  const events = [];
  /** @type {((e: OrqisEvent) => void)[]} */
  const listeners = [];
  return {
    /**
     * @param {EventType} type
     * @param {string} summary
     * @param {{ taskId?: string, data?: Record<string, unknown> }} [extra]
     */
    emit(type, summary, extra = {}) {
      if (!EVENT_TYPES.includes(type)) throw new Error(`Unknown event type: ${type}`);
      /** @type {OrqisEvent} */
      const event = {
        seq: events.length + 1,
        ts: now(),
        runId: runId ?? "",
        type,
        summary: redact(String(summary)).slice(0, 300),
        ...(extra.taskId ? { taskId: extra.taskId } : {}),
        ...(extra.data ? { data: scrub(extra.data) } : {}),
      };
      events.push(event);
      for (const l of listeners) l(event);
      return event;
    },
    /** @param {(e: OrqisEvent) => void} fn */
    subscribe(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
    /** @param {number} [afterSeq] */
    replay(afterSeq = 0) { return events.filter((e) => e.seq > afterSeq); },
    all() { return [...events]; },
  };
}
