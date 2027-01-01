// Explicit state machine. Application code, not an LLM, decides transitions.
/** @typedef {import('./types').AgentState} AgentState */
import { IllegalTransitionError } from "./errors.js";

/** @type {AgentState[]} */
export const AGENT_STATES = [
  "QUEUED", "RUNNING", "WAITING", "VALIDATING", "COMPLETED", "FAILED", "RETRYING", "CANCELLED",
  "PENDING", "READY", "WAITING_QUOTA", "CHECKING", "VERIFYING", "PASSED", "UNRESOLVED", "BLOCKED",
];

/** Aliases between the master spec's vocabulary and the build prompt's task states. */
export const STATE_ALIASES = {
  PENDING: "QUEUED", QUEUED: "PENDING",
  WAITING_QUOTA: "WAITING", WAITING: "WAITING_QUOTA",
  CHECKING: "VALIDATING", VALIDATING: "CHECKING", VERIFYING: "VALIDATING",
  PASSED: "COMPLETED", COMPLETED: "PASSED",
  READY: "RETRYING", RETRYING: "READY",
};

/** @type {Record<AgentState, AgentState[]>} */
const TRANSITIONS = {
  QUEUED: ["RUNNING", "WAITING", "CANCELLED"],
  RUNNING: ["VALIDATING", "FAILED", "CANCELLED", "WAITING"],
  WAITING: ["RUNNING", "CANCELLED", "FAILED"],
  VALIDATING: ["COMPLETED", "FAILED", "RETRYING", "CANCELLED"],
  FAILED: ["RETRYING", "CANCELLED"],
  RETRYING: ["RUNNING", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
  PENDING: ["READY", "WAITING_QUOTA", "CANCELLED", "BLOCKED"],
  READY: ["RUNNING", "WAITING_QUOTA", "CANCELLED"],
  WAITING_QUOTA: ["READY", "CANCELLED"],
  CHECKING: ["VERIFYING", "PASSED", "READY", "FAILED", "CANCELLED"],
  VERIFYING: ["PASSED", "UNRESOLVED", "READY", "FAILED", "CANCELLED"],
  PASSED: ["CHECKING"],
  UNRESOLVED: ["READY"],
  BLOCKED: ["READY", "CANCELLED"],
};

/** @param {AgentState} from @param {AgentState} to @returns {AgentState} */
export function transition(from, to) {
  if (!AGENT_STATES.includes(to)) throw new IllegalTransitionError(from, to);
  if (!(TRANSITIONS[from] ?? []).includes(to)) throw new IllegalTransitionError(from, to);
  return to;
}

/** @param {AgentState} from @param {AgentState} to */
export const canTransition = (from, to) => (TRANSITIONS[from] ?? []).includes(to);
export const isTerminal = (/** @type {AgentState} */ s) => ["COMPLETED", "FAILED", "CANCELLED", "PASSED", "UNRESOLVED"].includes(s);
