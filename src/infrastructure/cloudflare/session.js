// Signed HttpOnly same-site session cookies. No secret or key in the browser.
/** @typedef {import('../../domain/types').Principal} Principal */
import { AuthorizationError } from "../../domain/errors.js";

const COOKIE = "orqis_session";
const SESSION_MS = 12 * 60 * 60 * 1000;

/** @param {Uint8Array} bytes */
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** @param {string} s */
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** @param {string} secret @param {string} material */
async function hmac(secret, material) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(material));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @param {string} a @param {string} b */
export function constantTimeEqual(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** @param {string} secret @param {Principal} principal */
export async function signSession(secret, principal) {
  const body = b64(new TextEncoder().encode(JSON.stringify(principal)));
  return `${body}.${await hmac(secret, body)}`;
}

/** @param {string} secret @param {string | null} token @param {() => number} [now] */
export async function verifySession(secret, token, now = () => Date.now()) {
  if (!token || !secret) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = await hmac(secret, body);
  if (!constantTimeEqual(sig, expected)) return null;
  try {
    /** @type {Principal} */
    const p = JSON.parse(new TextDecoder().decode(unb64(body)));
    if (!p.userId || !p.sessionId || p.expiresAt <= now()) return null;
    if (!["owner", "guest"].includes(p.role)) return null;
    return p;
  } catch { return null; }
}

/** @param {string | null} header */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** @param {string} token */
export const sessionCookie = (token) => `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`;
export const clearCookie = () => `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

export function createLoginLimiter({ max = 5, windowMs = 60_000, now = () => Date.now() } = {}) {
  /** @type {Map<string, number[]>} */
  const hits = new Map();
  return {
    /** @param {string} ip */
    check(ip) {
      const t = now();
      const recent = (hits.get(ip) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= max) { hits.set(ip, recent); return false; }
      recent.push(t);
      hits.set(ip, recent);
      return true;
    },
  };
}

/**
 * Owner uses APP_PASSWORD; a friend uses the optional GUEST_PASSWORD.
 * Guest sessions get their own identity and can never see owner Worker secrets.
 * @param {{ password: string, env: Record<string, unknown>, ip: string, limiter: {check(ip:string):boolean}, now?: () => number }} input
 */
export async function login(input) {
  const now = input.now ?? (() => Date.now());
  if (!input.limiter.check(input.ip)) throw new AuthorizationError("Too many login attempts, try again in a minute");
  const app = typeof input.env.APP_PASSWORD === "string" ? input.env.APP_PASSWORD : "";
  const guest = typeof input.env.GUEST_PASSWORD === "string" ? input.env.GUEST_PASSWORD : "";
  if (!app) throw new AuthorizationError("APP_PASSWORD is not set");
  const isOwner = constantTimeEqual(input.password, app);
  const isGuest = !isOwner && !!guest && constantTimeEqual(input.password, guest);
  if (!isOwner && !isGuest) return null;
  /** @type {Principal} */
  const principal = {
    userId: isOwner ? "owner" : `guest:${crypto.randomUUID()}`,
    role: isOwner ? "owner" : "guest",
    sessionId: crypto.randomUUID(),
    expiresAt: now() + SESSION_MS,
  };
  const secret = input.env.SESSION_SECRET;
  if (typeof secret !== "string" || !secret) throw new AuthorizationError("SESSION_SECRET is not set");
  return { principal, cookie: sessionCookie(await signSession(secret, principal)) };
}

/** CSRF: cookie-authenticated writes must come from our own origin. */
export function assertSameOrigin(req) {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients without Origin
  const url = new URL(req.url);
  if (new URL(origin).host !== url.host) throw new AuthorizationError("Cross-origin request refused");
  return true;
}
