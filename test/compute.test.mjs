// Compute abstraction, resource-aware routing and Oracle safety (no VM needed).
import test from "node:test";
import assert from "node:assert/strict";
import { createReservations, cloudflareComputeProvider, oracleComputeProvider, instinctProvider, createComputeRouter } from "../src/application/compute.js";
import { ComputeUnavailableError, AuthorizationError } from "../src/domain/errors.js";
import { createMockCompute, computeRequest } from "./mocks.mjs";

test("lightweight control-plane compute refuses heavy jobs", async () => {
  const p = cloudflareComputeProvider();
  assert.deepEqual(p.capabilities().python, false);
  assert.equal((await p.submitJob(computeRequest({ type: "text", requirements: { cpu: 0, ramMb: 16, gpu: false, timeoutSeconds: 5 } }))).status, "COMPLETED");
  await assert.rejects(() => p.submitJob(computeRequest()), ComputeUnavailableError);
  await assert.rejects(() => p.submitJob(computeRequest({ type: "browser" })), ComputeUnavailableError);
});

test("Oracle adapter is disabled and inert without an endpoint and token", async () => {
  const p = oracleComputeProvider();
  assert.equal(p.enabled, false);
  assert.equal(await p.health(), "UNKNOWN");
  await assert.rejects(() => p.submitJob(computeRequest()), ComputeUnavailableError);
});

test("Oracle available: signed request, completion, timeout status and cancel", async () => {
  /** @type {any[]} */
  const seen = [];
  const fake = async (url, init) => {
    seen.push({ url: String(url), init });
    if (String(url).endsWith("/health")) return new Response("ok", { status: 200 });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ status: "COMPLETED" });
  };
  const p = oracleComputeProvider({ enabled: true, endpoint: "https://compute.example.test", serviceToken: "service-token-test", fetchImpl: fake });
  assert.equal(p.enabled, true);
  assert.equal(await p.health(), "ONLINE");
  const job = await p.submitJob(computeRequest());
  assert.equal(job.providerId, "oracle");
  assert.equal(job.status, "QUEUED");
  const sig = seen.find((x) => x.init?.method === "POST").init.headers;
  assert.match(sig["x-orqis-signature"], /^[0-9a-f]{64}$/);
  assert.equal(sig["x-orqis-job-id"], "job-1");
  assert.ok(Number(sig["x-orqis-timestamp"]) > 0);
  assert.equal(await p.getJobStatus("job-1"), "COMPLETED");
  await p.cancelJob("job-1");
  assert.equal((await p.getUsage()).providerId, "oracle");
});

test("unauthorized Oracle job and jobs requesting secrets are rejected", async () => {
  const fake = async () => new Response("", { status: 401 });
  const p = oracleComputeProvider({ enabled: true, endpoint: "https://compute.example.test", serviceToken: "service-token-test", fetchImpl: fake });
  await assert.rejects(() => p.submitJob(computeRequest()), AuthorizationError);
  await assert.rejects(() => p.submitJob(computeRequest({ permissions: { network: false, filesystem: "workspace-only", secrets: true } })), AuthorizationError);
  assert.equal(await p.health(), "DEGRADED");
});

test("Instinct stays a disabled interface placeholder", async () => {
  const p = instinctProvider();
  assert.equal(p.enabled, false);
  assert.equal(p.capabilities().gpu, true);
  await assert.rejects(() => p.submitJob(computeRequest()), ComputeUnavailableError);
});

test("compute router routes Python to Oracle, never to a Worker", async () => {
  const oracle = createMockCompute({ id: "oracle" });
  const router = createComputeRouter({ providers: [cloudflareComputeProvider(), oracle] });
  const choice = await router.select(computeRequest());
  assert.equal(choice.provider.id, "oracle");
  const out = await router.submit(computeRequest({ jobId: "job-2" }));
  assert.equal(out.queued, false);
  assert.equal(out.job.providerId, "oracle");
});

test("Oracle unavailable, insufficient capacity and GPU-only work all queue", async () => {
  const offline = createMockCompute({ id: "oracle", online: false });
  const r1 = createComputeRouter({ providers: [cloudflareComputeProvider(), offline] });
  assert.equal((await r1.select(computeRequest())).queue, true);
  assert.equal((await r1.submit(computeRequest())).queued, true);
  const r2 = createComputeRouter({ providers: [cloudflareComputeProvider(), createMockCompute({ id: "oracle" })] });
  const tooBig = computeRequest({ requirements: { cpu: 8, ramMb: 99_999, gpu: false, timeoutSeconds: 120 } });
  assert.equal((await r2.select(tooBig)).queue, true);
  assert.equal((await r2.select(computeRequest({ requirements: { cpu: 0, ramMb: 512, gpu: true, timeoutSeconds: 120 } }))).queue, true);
});

test("resource reservations prevent oversubscribing a 12 GB free VM", () => {
  const caps = { cpu: true, gpu: false, python: true, browser: true, longRunning: true, maxCpu: 2, maxRamMb: 12288, maxRuntimeSeconds: 900 };
  const r = createReservations([{ id: "oracle" }]);
  const jobs = Array.from({ length: 5 }, (_, i) => computeRequest({ jobId: "j" + i, requirements: { cpu: 0.5, ramMb: 4096, gpu: false, timeoutSeconds: 120 } }));
  const accepted = jobs.filter((j) => r.tryReserve("oracle", j, caps));
  assert.equal(accepted.length, 3); // 3 x 4 GB fits in 12 GB; 4 does not
  r.release("oracle", accepted[0]);
  assert.equal(r.tryReserve("oracle", jobs[4], caps), true);
  assert.equal(r.available("oracle", caps).ramMb, 0);
  assert.equal(r.usage("oracle").activeJobs, 3);
});

test("job failure and timeout are surfaced as statuses, not silent success", async () => {
  const p = createMockCompute({ failJobs: ["job-1"] });
  assert.equal((await p.submitJob(computeRequest())).status, "FAILED");
  const router = createComputeRouter({ providers: [p] });
  const choice = await router.select(computeRequest({ jobId: "job-3" }));
  assert.equal(choice.provider.id, "mock-compute");
  assert.equal((await router.select(computeRequest({ jobId: "job-4", requirements: { cpu: 1, ramMb: 512, gpu: false, timeoutSeconds: 9999 } }))).queue, true);
});
