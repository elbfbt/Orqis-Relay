// Zero-cost policy, free model router and user-scoped failover.
import test from "node:test";
import assert from "node:assert/strict";
import { ZERO_COST_MODE, COST_POLICY, hardBillingGuard, assertZeroCost } from "../src/domain/cost-policy.js";
import { MODEL_REGISTRY, PROVIDER_REGISTRY, getProvider } from "../src/domain/model-registry.js";
import { selectModel, failover } from "../src/application/router.js";
import { PolicyViolationError, QuotaExhaustedError } from "../src/domain/errors.js";
import { owner, guest } from "./mocks.mjs";

const creds = { groq: "KEY_A_GROQ_abcdefgh", openrouter: "KEY_A_OR_abcdefgh", gemini: "KEY_A_GEM_abcdefgh" };

test("ZERO_COST_MODE is always on and enforced in code", () => {
  assert.equal(ZERO_COST_MODE, true);
  assert.equal(COST_POLICY.neverUsePaidModels, true);
  assert.equal(hardBillingGuard({ provider: "paid", requiresPayment: true }), "reject");
  assert.equal(hardBillingGuard({ provider: "paid", cost: 0.01 }), "reject");
  assert.equal(hardBillingGuard({ provider: "paid", freeTier: false }), "reject");
  assert.equal(hardBillingGuard({ provider: "groq", freeTier: true, freeQuota: 0 }), "queue");
  assert.equal(hardBillingGuard({ provider: "groq", freeTier: true, freeQuota: 5 }), "allow");
});

test("paid provider + ZERO_COST_MODE -> rejected, even with a user's own key", () => {
  assert.throws(() => assertZeroCost({ provider: "paid-pro", requiresPayment: true, freeTier: true }), PolicyViolationError);
  assert.throws(() => assertZeroCost({ provider: "paid-pro", freeTier: false }), PolicyViolationError);
  assert.equal(getProvider("paid-pro"), null);
  assert.ok(MODEL_REGISTRY.every((m) => m.freeTier === true));
  assert.ok(PROVIDER_REGISTRY.every((p) => p.requiresPayment === false && p.cost.hardLimit === true));
  assert.ok(MODEL_REGISTRY.every((m) => m.dateChecked === "2027-01-01"));
});

test("user-selected model wins but cannot override the free-only policy", () => {
  const r = selectModel({ principal: owner, credentials: creds, preferredModelId: "qwen" });
  assert.equal(r.model.id, "qwen");
  assert.equal(r.credentialSource, "Your API key");
  assert.equal(r.reason, "Your selected model");
  assert.throws(() => selectModel({ principal: owner, credentials: creds, preferredModelId: "gpt-5-pro" }), QuotaExhaustedError);
});

test("private switch excludes models that train on prompts", () => {
  const r = selectModel({ principal: owner, credentials: creds, privateMode: true });
  assert.ok(r.model.trainsOnData === false);
  assert.ok(MODEL_REGISTRY.find((m) => m.id === "gemini").trainsOnData);
});

test("capability-aware routing: vision and effort only where supported", () => {
  assert.equal(selectModel({ principal: owner, credentials: creds, capabilities: { vision: true } }).model.vision, true);
  assert.equal(selectModel({ principal: owner, credentials: creds, capabilities: { effort: true }, preferredModelId: "oss120" }).model.id, "oss120");
  assert.throws(() => selectModel({ principal: owner, credentials: creds, capabilities: { effort: true }, preferredModelId: "orfree" }), QuotaExhaustedError);
  assert.throws(() => selectModel({ principal: owner, credentials: creds, capabilities: { minContext: 200000 } }), QuotaExhaustedError);
});

test("only the user's own configured providers are eligible", () => {
  assert.throws(() => selectModel({ principal: guest, credentials: {} }), QuotaExhaustedError);
  const r = selectModel({ principal: guest, credentials: { openrouter: "KEY_B_OR_abcdefgh" } });
  assert.equal(r.model.provider, "openrouter");
});

test("free provider exhausted -> next eligible free provider", () => {
  const quota = {
    groq: { provider: "groq", status: "EXHAUSTED", requestsRemaining: 0, reported: true },
    openrouter: { provider: "openrouter", status: "AVAILABLE", requestsRemaining: 12, reported: true },
  };
  const r = failover({ principal: owner, credentials: creds, quota }, "oss120");
  assert.equal(r.model.provider, "openrouter");
});

test("all free providers exhausted -> queue, never paid fallback", () => {
  const quota = Object.fromEntries(PROVIDER_REGISTRY.map((p) => [p.id, { provider: p.id, status: "EXHAUSTED", requestsRemaining: 0, reported: true }]));
  assert.throws(() => selectModel({ principal: owner, credentials: creds, quota }), (e) =>
    e instanceof QuotaExhaustedError && /Queue task/.test(e.message) && !/paid/i.test(e.message));
  assert.equal(getProvider("paid"), null);
});
