// Safe development mode: no external API calls, no quota consumed.
/** @typedef {import('../src/domain/types').ComputeProvider} ComputeProvider */
/** @typedef {import('../src/domain/types').ComputeCapabilities} ComputeCapabilities */

export const SOURCES = [
  { id: "src-1", url: "https://uni.example.edu/fees", text: "Tuition is 3000 EUR per year for international students. Deadline 15 June 2027.", official: true, fetchedAt: Date.now() },
  { id: "src-2", url: "https://uni.example.edu/eligibility", text: "Egyptian applicants need a dental degree and a CGPA of 2.5.", official: true, fetchedAt: Date.now() },
];

export function claimsOutput(fields = ["tuition", "eligibility"]) {
  const byField = {
    tuition: { field: "tuition", value: "3000 EUR per year", sourceId: "src-1", quote: "Tuition is 3000 EUR per year" },
    eligibility: { field: "eligibility", value: "Egyptian applicants need a dental degree", sourceId: "src-2", quote: "Egyptian applicants need a dental degree" },
    deadline: { field: "deadline", value: "15 June 2027", sourceId: "src-1", quote: "Deadline 15 June 2027" },
  };
  return JSON.stringify({ claims: fields.map((f) => byField[f]).filter(Boolean), searchesTried: ["official tuition"], notFound: [] });
}

/** MockLLMProvider: real async concurrency, configurable failures. */
export function createMockLLM({ delayMs = 5, handler, failModels = [], quotaModels = [] } = {}) {
  const calls = [];
  let active = 0, maxActive = 0;
  return {
    calls,
    get maxActive() { return maxActive; },
    async generate({ model, messages }) {
      active++; maxActive = Math.max(maxActive, active);
      const context = JSON.parse(messages.at(-1).content);
      calls.push({ model, context });
      try {
        await new Promise((r) => setTimeout(r, delayMs));
        if (failModels.includes(model)) throw new Error("Mock provider timeout 503");
        if (quotaModels.includes(model)) { const e = new Error("429 rate limit"); e.errorClass = "quota-exhausted"; throw e; }
        const text = handler ? handler(context, model) : context.claims !== undefined ? "Synthesized answer" : claimsOutput(context.require ?? []);
        return { text, model: model ?? "mock" };
      } finally { active--; }
    },
  };
}

/** MockComputeProvider: no VM, no container, no network. */
export function createMockCompute({ id = "mock-compute", enabled = true, online = true, maxRamMb = 4096, maxCpu = 2, failJobs = [] } = {}) {
  /** @type {Record<string, string>} */
  const statuses = {};
  /** @type {import('../src/domain/types').ComputeCapabilities} */
  const caps = { cpu: true, gpu: false, python: true, browser: false, longRunning: true, maxCpu, maxRamMb, maxRuntimeSeconds: 900 };
  /** @type {ComputeProvider} */
  const p = {
    id, enabled,
    capabilities: () => caps,
    async submitJob(req) { statuses[req.jobId] = failJobs.includes(req.jobId) ? "FAILED" : "RUNNING"; return { ...req, providerId: id, status: statuses[req.jobId], submittedAt: Date.now() }; },
    async getJobStatus(jobId) { if (statuses[jobId] === "RUNNING") statuses[jobId] = "COMPLETED"; return statuses[jobId] ?? "FAILED"; },
    async cancelJob(jobId) { statuses[jobId] = "CANCELLED"; },
    async getUsage() { return { providerId: id, cpuReserved: 0, ramMbReserved: 0, activeJobs: Object.values(statuses).filter((s) => s === "RUNNING").length }; },
    async health() { return online ? "ONLINE" : "OFFLINE"; },
  };
  return p;
}

export function createMockStorage() {
  const m = new Map();
  return {
    async get(k) { const e = m.get(k); if (!e) return null; if (e.expiresAt && e.expiresAt <= Date.now()) { m.delete(k); return null; } return e.value; },
    async set(k, v, ttl) { m.set(k, { value: v, expiresAt: ttl ? Date.now() + ttl : null }); },
    async delete(k) { m.delete(k); },
    async keys(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
    raw: m,
  };
}

export function computeRequest(overrides = {}) {
  return {
    jobId: "job-1", userId: "user-a", runId: "run-1", type: "python",
    requirements: { cpu: 1, ramMb: 512, gpu: false, timeoutSeconds: 120 },
    inputArtifacts: [], permissions: { network: false, filesystem: "workspace-only", secrets: false },
    ...overrides,
  };
}

export const owner = { userId: "owner", role: "owner", sessionId: "s1", expiresAt: Date.now() + 100000 };
export const guest = { userId: "guest:abc", role: "guest", sessionId: "s2", expiresAt: Date.now() + 100000 };
