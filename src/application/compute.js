// Generic compute plane abstraction. Nothing here provisions infrastructure.
/** @typedef {import('../domain/types').ComputeProvider} ComputeProvider */
/** @typedef {import('../domain/types').ComputeCapabilities} ComputeCapabilities */
/** @typedef {import('../domain/types').ComputeJobRequest} ComputeJobRequest */
/** @typedef {import('../domain/types').ComputeJob} ComputeJob */
/** @typedef {import('../domain/types').ComputeJobStatus} ComputeJobStatus */
import { hardBillingGuard } from "../domain/cost-policy.js";
import { ComputeUnavailableError, PolicyViolationError, AuthorizationError } from "../domain/errors.js";

/** Resource reservations so a free VM is never oversubscribed. */
export function createReservations(providers) {
  /** @type {Record<string, { cpu: number, ramMb: number, jobs: Set<string> }>} */
  const used = Object.fromEntries(providers.map((p) => [p.id, { cpu: 0, ramMb: 0, jobs: new Set() }]));
  return {
    /** @param {string} id @param {ComputeJobRequest} job @param {ComputeCapabilities} caps */
    tryReserve(id, job, caps) {
      const u = used[id];
      if (!u) return false;
      const cpu = job.requirements.cpu, ram = job.requirements.ramMb;
      if (cpu > caps.maxCpu || ram > caps.maxRamMb) return false;
      if (job.requirements.timeoutSeconds > caps.maxRuntimeSeconds) return false;
      if (u.jobs.has(job.jobId)) return false;
      if (u.cpu + cpu > caps.maxCpu || u.ramMb + ram > caps.maxRamMb) return false;
      u.cpu += cpu; u.ramMb += ram; u.jobs.add(job.jobId);
      return true;
    },
    /** @param {string} id @param {ComputeJobRequest} job */
    release(id, job) {
      const u = used[id];
      if (!u || !u.jobs.has(job.jobId)) return false;
      u.jobs.delete(job.jobId);
      u.cpu = Math.max(0, u.cpu - job.requirements.cpu);
      u.ramMb = Math.max(0, u.ramMb - job.requirements.ramMb);
      return true;
    },
    /** @param {string} id @param {ComputeCapabilities} caps */
    available(id, caps) { const u = used[id]; return { cpu: Math.max(0, caps.maxCpu - (u?.cpu ?? 0)), ramMb: Math.max(0, caps.maxRamMb - (u?.ramMb ?? 0)) }; },
    /** @param {string} id */
    usage(id) { const u = used[id] ?? { cpu: 0, ramMb: 0, jobs: new Set() }; return { providerId: id, cpuReserved: u.cpu, ramMbReserved: u.ramMb, activeJobs: u.jobs.size }; },
  };
}

/** Lightweight control-plane compute: no Python, no browser, no long jobs. */
export function cloudflareComputeProvider({ now = () => Date.now() } = {}) {
  /** @type {ComputeCapabilities} */
  const caps = { cpu: true, gpu: false, python: false, browser: false, longRunning: false, maxCpu: 2, maxRamMb: 128, maxRuntimeSeconds: 10 };
  /** @type {Map<string, ComputeJob>} */
  const jobs = new Map();
  return /** @type {ComputeProvider} */ ({
    id: "cloudflare", enabled: true,
    capabilities: () => caps,
    async submitJob(request) {
      if (request.requirements.timeoutSeconds > caps.maxRuntimeSeconds) throw new ComputeUnavailableError("Long job must not run inside a Worker");
      if (request.type === "python" || request.type === "browser" || request.requirements.ramMb > caps.maxRamMb) throw new ComputeUnavailableError("Heavy job must not run inside a Worker");
      /** @type {ComputeJob} */
      const job = { ...request, providerId: "cloudflare", status: "COMPLETED", submittedAt: now(), completedAt: now() };
      jobs.set(job.jobId, job);
      return job;
    },
    async getJobStatus(jobId) { return jobs.get(jobId)?.status ?? "FAILED"; },
    async cancelJob(jobId) { const j = jobs.get(jobId); if (j) j.status = "CANCELLED"; },
    async getUsage() { return { providerId: "cloudflare", cpuReserved: 0, ramMbReserved: 0, activeJobs: [...jobs.values()].filter((j) => j.status === "RUNNING").length }; },
    async health() { return "ONLINE"; },
  });
}

/**
 * Oracle Always Free adapter. Disabled by default and inert without an endpoint
 * and service token. No endpoint, IP, OCID or credential is fabricated here.
 * Requests are HMAC-signed with a timestamp + job id for replay protection.
 */
export function oracleComputeProvider({
  endpoint = "", serviceToken = "", enabled = false, fetchImpl = fetch,
  maxRamMb = 12288, maxOcpu = 2, now = () => Date.now(),
} = {}) {
  /** @type {ComputeCapabilities} */
  const caps = { cpu: true, gpu: false, python: true, browser: true, longRunning: true, maxCpu: maxOcpu, maxRamMb, maxRuntimeSeconds: 900 };
  /** @type {Map<string, ComputeJob>} */
  const jobs = new Map();
  const ready = enabled && !!endpoint && !!serviceToken;
  async function signedHeaders(method, path, body) {
    const ts = String(now());
    const jobId = path.split("/").pop() ?? "";
    const material = `${method}.${ts}.${jobId}.${body}`;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serviceToken), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(material));
    const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return { "content-type": "application/json", "x-orqis-timestamp": ts, "x-orqis-signature": hex, "x-orqis-job-id": jobId };
  }
  return /** @type {ComputeProvider} */ ({
    id: "oracle", enabled: ready,
    capabilities: () => ({ ...caps, maxRamMb, maxRuntimeSeconds: 900, cpu: maxOcpu > 0 }),
    async submitJob(request) {
      if (!ready) throw new ComputeUnavailableError("Oracle compute provider is disabled (no endpoint/token configured)");
      if (request.permissions.secrets) throw new AuthorizationError("Compute job may not receive secrets");
      if (request.requirements.timeoutSeconds > caps.maxRuntimeSeconds) throw new ComputeUnavailableError("Job exceeds the Always Free runtime envelope");
      const body = JSON.stringify(request);
      const headers = await signedHeaders("POST", `/jobs/${request.jobId}`, body);
      const res = await fetchImpl(new URL(`/jobs/${request.jobId}`, endpoint), { method: "POST", headers, body });
      if (res.status === 401 || res.status === 403) throw new AuthorizationError("Oracle compute request rejected as unauthorized");
      if (!res.ok) throw new ComputeUnavailableError(`Oracle submit failed: HTTP ${res.status}`);
      /** @type {ComputeJob} */
      const job = { ...request, providerId: "oracle", status: "QUEUED", submittedAt: now() };
      jobs.set(job.jobId, job);
      return job;
    },
    async getJobStatus(jobId) {
      if (!ready) throw new ComputeUnavailableError("Oracle compute provider is disabled");
      const headers = await signedHeaders("GET", `/jobs/${jobId}`, "");
      const res = await fetchImpl(new URL(`/jobs/${jobId}`, endpoint), { headers, signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new ComputeUnavailableError(`Oracle status failed: HTTP ${res.status}`);
      const data = await res.json();
      const status = /** @type {ComputeJobStatus} */ (data.status ?? "UNKNOWN");
      const job = jobs.get(jobId);
      if (job && ["COMPLETED", "FAILED", "CANCELLED", "TIMEOUT"].includes(status)) { job.status = status; job.completedAt = now(); }
      return status;
    },
    async cancelJob(jobId) {
      if (!ready) throw new ComputeUnavailableError("Oracle compute provider is disabled");
      const headers = await signedHeaders("DELETE", `/jobs/${jobId}`, "");
      await fetchImpl(new URL(`/jobs/${jobId}`, endpoint), { method: "DELETE", headers });
      const job = jobs.get(jobId);
      if (job) job.status = "CANCELLED";
    },
    async getUsage() { return { providerId: "oracle", cpuReserved: 0, ramMbReserved: 0, activeJobs: [...jobs.values()].filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length }; },
    async health() {
      if (!ready) return "UNKNOWN";
      try {
        const res = await fetchImpl(new URL("/health", endpoint), { signal: AbortSignal.timeout(5000) });
        return res.ok ? "ONLINE" : "DEGRADED";
      } catch { return "OFFLINE"; }
    },
  });
}

/** Future GPU / user-PC provider. Interface only; never required or online. */
export function instinctProvider() {
  return /** @type {ComputeProvider} */ ({
    id: "instinct", enabled: false,
    capabilities: () => ({ cpu: false, gpu: true, python: false, browser: false, longRunning: true, maxCpu: 0, maxRamMb: 0, maxRuntimeSeconds: 0 }),
    async submitJob() { throw new ComputeUnavailableError("Instinct provider is not available in this version"); },
    async getJobStatus() { return "FAILED"; },
    async cancelJob() {},
    async getUsage() { return { providerId: "instinct", cpuReserved: 0, ramMbReserved: 0, activeJobs: 0 }; },
    async health() { return "UNKNOWN"; },
  });
}

/**
 * Capability-aware compute router. Returns a queue decision when no free
 * capacity exists; never falls through to a paid provider.
 */
export function createComputeRouter({ providers, zeroCostMode = true, now = () => Date.now() } = /** @type {any} */ ({})) {
  const list = providers ?? [cloudflareComputeProvider(), oracleComputeProvider(), instinctProvider()];
  const reservations = createReservations(list);
  return {
    providers: list,
    reservations,
    /** @param {ComputeJobRequest} request */
    async select(request) {
      /** @type {string[]} */
      const reasons = [];
      for (const p of list) {
        const caps = p.capabilities();
        const guard = hardBillingGuard({ provider: p.id, requiresPayment: false, cost: 0, freeTier: true, freeQuota: 1 }, { zeroCostMode });
        if (guard === "reject") throw new PolicyViolationError("Paid compute refused");
        if (!p.enabled || (await p.health()) === "OFFLINE") { reasons.push(`${p.id}: unavailable`); continue; }
        if (request.requirements.gpu && !caps.gpu) { reasons.push(`${p.id}: no GPU`); continue; }
        if (request.type === "python" && !caps.python) { reasons.push(`${p.id}: no Python`); continue; }
        if (request.type === "browser" && !caps.browser) { reasons.push(`${p.id}: no browser`); continue; }
        if (request.requirements.timeoutSeconds > caps.maxRuntimeSeconds) { reasons.push(`${p.id}: runtime too long`); continue; }
        if (request.requirements.ramMb > caps.maxRamMb) { reasons.push(`${p.id}: insufficient capacity`); continue; }
        const usage = await p.getUsage();
        const freeCapacity = usage.cpuReserved <= 0 && usage.ramMbReserved <= 0;
        if (!reservations.tryReserve(p.id, request, caps)) { reasons.push(`${p.id}: capacity reserved`); continue; }
        if (!freeCapacity && usage.activeJobs > 2) { reservations.release(p.id, request); reasons.push(`${p.id}: BUSY`); continue; }
        return { provider: p, reason: `Eligible free capacity on ${p.id}`, now: now() };
      }
      return { queue: true, reason: `No free capacity: ${reasons.join("; ")}` };
    },
    /** @param {ComputeJobRequest} request */
    async submit(request) {
      const choice = await this.select(request);
      if ("queue" in choice) return { queued: true, reason: choice.reason };
      try { return { queued: false, job: await choice.provider.submitJob(request) }; }
      finally { reservations.release(choice.provider.id, request); }
    },
    async health() {
      /** @type {Record<string, string>} */
      const out = {};
      for (const p of list) out[p.id] = await p.health();
      return out;
    },
  };
}
