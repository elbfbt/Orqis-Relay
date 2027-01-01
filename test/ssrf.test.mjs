// SSRF, redirect and file-safety checks for tools.
import test from "node:test";
import assert from "node:assert/strict";
import { assertSafeUrl, assertAllowedOrigin, fetchChecked } from "../src/domain/url-safety.js";

test("public https URLs pass; internal and private addresses are refused", () => {
  assert.match(assertSafeUrl("https://uni.example.edu/fees"), /^https:/);
  for (const u of [
    "http://localhost/x", "http://127.0.0.1/x", "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1/x", "http://192.168.1.1/x", "http://172.16.0.1/x",
    "http://[::1]/x", "http://[fd00::1]/x", "http://[fe80::1]/x",
    "https://metadata.google.internal/x", "https://api.internal/x", "https://host.local/x",
  ]) assert.throws(() => assertSafeUrl(u), undefined, u);
});

test("protocol, credentials, ports and size are restricted", () => {
  for (const u of ["ftp://uni.example.edu", "file:///etc/passwd", "https://user:pass@uni.example.edu", "https://uni.example.edu:22/x", "not a url"]) {
    assert.throws(() => assertSafeUrl(u), undefined, u);
  }
  assert.throws(() => assertSafeUrl("https://evil.example.test", { allowedHosts: ["uni.example.edu"] }));
});

test("URL fetch only from the user's prompt, search results or same-site links", () => {
  const opts = { promptUrls: ["https://uni.example.edu"], searchResults: ["https://other.example.org/a"], sameSiteHost: "uni.example.edu" };
  assert.equal(assertAllowedOrigin("https://uni.example.edu/page", opts), true);
  assert.equal(assertAllowedOrigin("https://other.example.org/b", opts), true);
  assert.throws(() => assertAllowedOrigin("https://attacker.example.test/x", opts));
});

test("redirects are revalidated and never followed automatically", async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
    return new Response("ok");
  };
  await assert.rejects(() => fetchChecked("https://uni.example.edu", { fetchImpl: fake }));
  assert.equal(calls[0].init.redirect, "manual");
});

test("oversized responses are refused before use", async () => {
  const fake = async () => new Response("x".repeat(2000));
  await assert.rejects(() => fetchChecked("https://uni.example.edu", { fetchImpl: fake, maxBytes: 100 }), /too large/i);
});
