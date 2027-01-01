// Hard billing guard. Backend-only: the UI is never trusted to keep us at $0.
/** @typedef {import('./types').CostPolicy} CostPolicy */
import { PolicyViolationError } from "./errors.js";

/** Not a setting. Changing this requires an explicit future product decision. */
export const ZERO_COST_MODE = /** @type {true} */ (true);

export const COST_POLICY = /** @type {CostPolicy} */ ({
  zeroCostMode: true,
  neverUsePaidModels: true,
  neverExceedFreeInfrastructure: true,
  queueWhenExhausted: true,
});

export const COST_DISPLAY = { infrastructureSpend: "$0.00", label: "Infrastructure cost" };

/**
 * The only decision function for whether a resource may be used.
 * @param {{ provider: string, requiresPayment?: boolean, cost?: number, freeTier?: boolean, freeQuota?: number }} candidate
 * @param {{ zeroCostMode?: boolean }} [policy]
 * @returns {"allow" | "queue" | "reject"}
 */
export function hardBillingGuard(candidate, policy = COST_POLICY) {
  if (!policy.zeroCostMode) throw new PolicyViolationError("Zero-cost mode cannot be disabled in this version");
  if (candidate.requiresPayment || (candidate.cost ?? 0) > 0 || candidate.freeTier === false) return "reject";
  if ((candidate.freeQuota ?? 1) <= 0) return "queue";
  return "allow";
}

/**
 * @param {{ provider: string, freeTier?: boolean, requiresPayment?: boolean, cost?: number, freeQuota?: number }} model
 * @param {{ zeroCostMode?: boolean }} [policy]
 * @returns {"allow" | "queue" | "reject"}
 */
export function assertZeroCost(model, policy = COST_POLICY) {
  const decision = hardBillingGuard(model, policy);
  if (decision === "reject") {
    throw new PolicyViolationError(`Paid resource refused under ZERO_COST_MODE: ${model.provider}`);
  }
  return decision;
}
