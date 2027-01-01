// API layer: UI -> API -> orchestrator -> adapters. React never sees a key.
/** @typedef {import('../domain/types').Principal} Principal */
import { login, verifySession, parseCookies, clearCookie, assertSameOrigin, createLoginLimiter } from "../infrastructure/cloudflare/session.js";
import { createCredentialVault, d1Store } from "../infrastructure/cloudflare/credential-vault.js";
import { resolveCredentials, describeProviders } from "../application/credentials.js";
import { createUserLLMProvider } from "../infrastructure/providers/llm.js";
import { createOrchestrator } from "../application/orchestrator.js";
import { createMemoryRunStore } from "../infrastructure/database/memory-store.js";
import { validatePlan } from "../domain/workflow.js";
import { createComputeRouter } from "../application/compute.js";
import { ZERO_COST_MODE, COST_POLICY, COST_DISPLAY } from "../domain/cost-policy.js";
import { publicError, AuthorizationError, PolicyViolationError, ProviderNotConfiguredError } from "../domain/errors.js";
import { redact } from "../domain/events.js";
import { PROVIDER_REGISTRY, MODEL_REGISTRY, DATE_CHECKED } from "../domain/model-registry.js";
import { createMemoryChatStore } from "../infrastructure/database/memory-chat-store.js";
import { askStream, toEventStream } from "../infrastructure/providers/stream.js";

/** Module-scope state is per-isolate; a Durable Object vault is a later phase. */
const limiter = createLoginLimiter();
const runStore = createMemoryRunStore();
const chatStore = createMemoryChatStore();
/** @type {ReturnType<typeof createCredentialVault> | null} */
let vaultCache = null;

/** @param {Record<string, unknown>} env */
export function createContext(env) {
  if (!vaultCache) {
    vaultCache = createCredentialVault({
      ...(env.DB ? { store: d1Store(env.DB) } : {}),
      ...(typeof env.CREDENTIAL_ENCRYPTION_KEY === "string" ? { encryptionSecret: env.CREDENTIAL_ENCRYPTION_KEY } : {}),
    });
  }
  return { vault: vaultCache, runStore, chatStore, limiter };
}

/** @param {Request} req @param {Record<string, unknown>} env */
export async function authenticate(req, env) {
  const app = typeof env.APP_PASSWORD === "string" ? env.APP_PASSWORD : "";
  const header = req.headers.get("x-app-password");
  // Backwards compatible owner path used by the existing page and tests.
  if (app && header === app) {
    return /** @type {Principal} */ ({ userId: "owner", role: "owner", sessionId: "password-header", expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
  }
  const token = parseCookies(req.headers.get("cookie"))["orqis_session"];
  return verifySession(typeof env.SESSION_SECRET === "string" ? env.SESSION_SECRET : "", token);
}

/** @param {Request} req */
async function jsonBody(req) {
  try { return await req.json(); } catch { return {}; }
}

/** @param {unknown} e */
const fail = (e) => {
  const p = publicError(e);
  const status = e instanceof AuthorizationError ? 403 : e instanceof PolicyViolationError ? 409 : 400;
  return Response.json({ error: redact(p.error), code: p.code }, { status });
};

/**
 * @param {Request} req @param {Record<string, unknown>} env @param {Principal} principal
 * @returns {Promise<Response|null>} null => let the baseline worker handle it
 */
export async function handleApiRequest(req, env, principal) {
  const { pathname } = new URL(req.url);
  const ctx = createContext(env);
  const method = req.method;

  if (pathname === "/api/auth/login" && method === "POST") {
    const { password } = await jsonBody(req);
    assertSameOrigin(req);
    try {
      const result = await login({ password: String(password ?? ""), env, ip: req.headers.get("cf-connecting-ip") ?? "unknown", limiter: ctx.limiter });
      if (!result) return Response.json({ error: "Wrong password" }, { status: 401 });
      return Response.json({ userId: result.principal.userId, role: result.principal.role, zeroCostMode: ZERO_COST_MODE }, { headers: { "set-cookie": result.cookie } });
    } catch (e) { return fail(e); }
  }
  if (pathname === "/api/auth/logout" && method === "POST") {
    assertSameOrigin(req);
    return Response.json({ ok: true }, { headers: { "set-cookie": clearCookie() } });
  }
  if (pathname === "/api/auth/session") {
    return Response.json({ userId: principal.userId, role: principal.role, zeroCostMode: ZERO_COST_MODE, costPolicy: COST_POLICY, ...COST_DISPLAY });
  }

  const credentials = await resolveCredentials({ principal, vault: ctx.vault });
  const configs = await ctx.vault.list(principal.userId);

  if (pathname === "/api/providers" && method === "GET") {
    return Response.json({ providers: describeProviders(principal, credentials, configs), costDisplay: COST_DISPLAY });
  }
  if (pathname === "/api/providers" && method === "POST") {
    assertSameOrigin(req);
    const { provider, apiKey, persist } = await jsonBody(req);
    if (typeof apiKey !== "string" || typeof provider !== "string") return Response.json({ error: "Provider and apiKey are required" }, { status: 400 });
    try {
      const scope = principal.role === "owner" && persist === true ? "persistent" : "session";
      const saved = await ctx.vault.put({ userId: principal.userId, provider, key: apiKey, scope });
      return Response.json({ provider, enabled: true, scope: saved.scope, credentialReference: saved.credentialReference, credentialLabel: "Your API key" });
    } catch (e) { return fail(e); }
  }
  if (pathname.startsWith("/api/providers/") && method === "DELETE") {
    assertSameOrigin(req);
    await ctx.vault.remove(principal.userId, decodeURIComponent(pathname.slice("/api/providers/".length)));
    return Response.json({ ok: true });
  }
  if (pathname === "/api/health") {
    const compute = createComputeRouter();
    return Response.json({
      status: "ok", zeroCostMode: ZERO_COST_MODE,
      infrastructure: "cloudflare",
      providers: Object.keys(credentials),
      providerRegistry: PROVIDER_REGISTRY.map((p) => p.id),
      compute: await compute.health(),
      costDisplay: COST_DISPLAY,
    });
  }
  if (pathname === "/api/registry") {
    return Response.json({
      models: MODEL_REGISTRY.filter((m) => !!credentials[m.provider]),
      providers: PROVIDER_REGISTRY.map((p) => ({ id: p.id })),
      dateChecked: DATE_CHECKED,
    });
  }
  if (pathname === "/api/chats" && method === "GET") {
    return Response.json({ chats: await ctx.chatStore.list(principal.userId) });
  }
  if (pathname === "/api/chats" && method === "POST") {
    assertSameOrigin(req);
    const { id, title, messages } = await jsonBody(req);
    try { return Response.json(await ctx.chatStore.save({ id, userId: principal.userId, title, messages })); }
    catch (e) { return fail(e); }
  }
  if (pathname.startsWith("/api/chats/") && method === "DELETE") {
    assertSameOrigin(req);
    try { await ctx.chatStore.remove(principal.userId, decodeURIComponent(pathname.slice("/api/chats/".length))); }
    catch (e) { return fail(e); }
    return Response.json({ ok: true });
  }
  if (pathname === "/api/chat/stream" && method === "POST") {
    assertSameOrigin(req);
    const { messages, ids, effort } = await jsonBody(req);
    if (!Object.keys(credentials).length) return fail(new ProviderNotConfiguredError());
    if (!Array.isArray(messages) || !messages.length || !Array.isArray(ids) || !ids.length) return Response.json({ error: "Message and model are required" }, { status: 400 });
    const model = MODEL_REGISTRY.find((m) => ids.includes(m.id) && !!credentials[m.provider]);
    if (!model) return Response.json({ error: "Choose a configured free model" }, { status: 400 });
    try {
      const upstream = await askStream({ model, messages, effort, credentials });
      return new Response(toEventStream(upstream), { headers: { "content-type": "text/event-stream;charset=utf-8", "cache-control": "no-cache" } });
    } catch (e) { return fail(e); }
  }
  if (pathname === "/api/runs" && method === "GET") {
    return Response.json({ runs: await ctx.runStore.list(principal.userId) });
  }
  if (pathname === "/api/runs" && method === "POST") {
    assertSameOrigin(req);
    const { objective, mode, plan } = await jsonBody(req);
    if (!Object.keys(credentials).length) return fail(new ProviderNotConfiguredError());
    if (typeof objective !== "string" || !objective.trim()) return Response.json({ error: "Objective is required" }, { status: 400 });
    try {
      validatePlan(plan);
      const engine = createOrchestrator({
        principal, credentials, llm: createUserLLMProvider({ credentials }),
        store: ctx.runStore, computeRouter: createComputeRouter(),
      });
      const out = await engine.run({ id: crypto.randomUUID(), objective, mode: mode ?? "auto", plan });
      return Response.json({ runId: out.run.id, status: out.run.status, events: out.events, result: out.result, ...COST_DISPLAY });
    } catch (e) { return fail(e); }
  }
  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (runMatch) {
    let run;
    try { run = await ctx.runStore.get(principal.userId, decodeURIComponent(runMatch[1])); }
    catch (e) { return fail(e); }
    if (!run) return Response.json({ error: "Run not found" }, { status: 404 });
    if (method === "POST") {
      const { action } = await jsonBody(req);
      if (action === "cancel") await ctx.runStore.save({ ...run, status: "CANCELLED" });
      return Response.json({ ok: true });
    }
    return Response.json(run);
  }
  const eventMatch = pathname.match(/^\/api\/events\/([^/]+)$/);
  if (eventMatch) {
    const run = await ctx.runStore.get(principal.userId, decodeURIComponent(eventMatch[1]));
    if (!run) return Response.json({ error: "Run not found" }, { status: 404 });
    const after = Number(new URL(req.url).searchParams.get("afterSeq") ?? 0);
    return Response.json({ events: run.events.filter((e) => e.seq > after) });
  }
  return null;
}

/** Unauthenticated routes get their own dispatch so `/` and login work. */
export async function handlePublicRequest(req, env) {
  const { pathname } = new URL(req.url);
  if (pathname === "/api/auth/login" && req.method === "POST") {
    return handleApiRequest(req, env, /** @type {Principal} */ ({ userId: "", role: "guest", sessionId: "", expiresAt: 0 }));
  }
  return null;
}
