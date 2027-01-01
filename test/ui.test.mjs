// UI-critical units: sanitised markdown, thinking suppression, streaming and files.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { renderMarkdown, stripThinking } from "../web/src/lib/markdown.ts";
import { estimateTokens, isImageFile, isPdf, safeName, tooBigForModel } from "../web/src/lib/files.ts";
import { createThinkStripper, toEventStream, toProviderMessages, askStream } from "../src/infrastructure/providers/stream.js";
import { MODEL_REGISTRY } from "../src/domain/model-registry.js";
import { ProviderNotConfiguredError } from "../src/domain/errors.js";
import { chatRequestSchema, runRequestSchema } from "../web/src/lib/schemas.ts";

const sse = (lines) => new ReadableStream({
  start(c) { const enc = new TextEncoder(); for (const l of lines) c.enqueue(enc.encode(l)); c.close(); },
});

test("markdown escapes HTML and only allows http(s) links", () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n[click](javascript:alert(1))\n\n[ok](https://example.com/a?b=1)\n\n**bold** and *small*\n\n- one\n- two');
  assert.ok(!html.includes("<script"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes('href="javascript'));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes('href="https://example.com/a?b=1"'));
  assert.ok(html.includes("noopener noreferrer nofollow"));
  assert.ok(html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<li>one</li>"));
  assert.ok(html.includes("<ul>"));
});

test("markdown removes code-fence content injection and private thinking", () => {
  const html = renderMarkdown("```\n<img src=x onerror=alert(1)>\n```");
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("<img"));
  assert.equal(stripThinking("before<think>secret reasoning</think>after").trim(), "beforeafter");
  assert.equal(stripThinking("visible<think>unfinished"), "visible");
  assert.ok(!renderMarkdown("visible<think>hidden</think>").includes("hidden"));
});

test("thinking tags split across stream chunks never reach the UI", () => {
  const strip = createThinkStripper();
  const parts = ["Hello ", "<th", "ink>secret", " reasoning</th", "ink> world"];
  assert.equal(parts.map(strip).join(""), "Hello  world");
});

test("provider SSE becomes our own SSE with a done frame", async () => {
  const upstream = sse([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"<think>hidden</think> there"}}]}\n\n',
    "data: [DONE]\n\n",
  ]);
  const out = await new Response(toEventStream(upstream)).text();
  assert.match(out, /"delta":"Hi"/);
  assert.match(out, /"done":true/);
  assert.ok(!out.includes("hidden"));
});

test("chat attachments become provider content parts, never stray keys", () => {
  const messages = toProviderMessages([
    { role: "user", content: "Look at this" },
    { role: "user", content: "Describe", attachments: [
      { name: "notes.txt", text: "A fact" }, { name: "pic.png", dataUrl: "data:image/png;base64,AAA" },
    ] },
  ]);
  assert.equal(messages[0].content, "Look at this");
  assert.ok(messages[1].content[0].text.includes("File: notes.txt"));
  assert.ok(messages[1].content[0].text.includes("A fact"));
  assert.deepEqual(messages[1].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } });
  assert.ok(!("attachments" in messages[1]));
});

test("streaming egress only accepts registered free models with the user's own key", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); return new Response(sse(["data: [DONE]\n\n"]), { status: 200 }); };
  const qwen = MODEL_REGISTRY.find((m) => m.id === "qwen");
  await askStream({ model: qwen, messages: [{ role: "user", content: "hi" }], credentials: { groq: "USER_KEY_abcdefgh" }, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.authorization, "Bearer USER_KEY_abcdefgh");
  assert.equal(calls[0].body.model, "qwen/qwen3.8-27b");
  assert.equal(calls[0].body.stream, true);
  await assert.rejects(() => askStream({ model: { ...qwen, model: "paid/model" }, messages: [], credentials: { groq: "x" }, fetchImpl }), /not in the free registry/);
  await assert.rejects(() => askStream({ model: qwen, messages: [], credentials: {}, fetchImpl }), ProviderNotConfiguredError);
});

test("file helpers classify safely and label token estimates", () => {
  assert.equal(isImageFile("a.PNG"), true);
  assert.equal(isPdf("scan.pdf"), true);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(safeName("../a/b.txt"), "__a_b.txt");
  assert.equal(tooBigForModel(100_000, 131_072), true);
  assert.equal(tooBigForModel(100, 131_072), false);
  assert.equal(tooBigForModel(1_000_000, 0), false); // unknown context: do not claim it fits
});

test("client schemas reject oversized messages, bad modes and bad plans", () => {
  assert.equal(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "hi" }], ids: ["qwen"], mode: "chat" }).success, true);
  assert.equal(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "" }], ids: [], mode: "battle" }).success, false);
  assert.equal(runRequestSchema.safeParse({ objective: "Compare programs", mode: "hybrid", plan: [{ id: "a", role: "researcher", goal: "x", needs: [], skills: [], tools: [], require: [], maxRetries: 1, state: "PENDING", attempts: 0 }] }).success, true);
  assert.equal(runRequestSchema.safeParse({ objective: "no", mode: "hybrid", plan: [] }).success, false);
});

test("built React assets are served at / when the ASSETS binding exists", async () => {
  let requested = "";
  const env = {
    APP_PASSWORD: "owner-password-test", SESSION_SECRET: "session-secret-test",
    ASSETS: { fetch: async (r) => { requested = new URL(r.url).pathname; return new Response("<!doctype html><title>Orqis Relay</title>", { headers: { "content-type": "text/html" } }); } },
  };
  const res = await worker.fetch(new Request("https://example.test/"), env);
  assert.equal(res.status, 200);
  assert.equal(requested, "/index.html");
  assert.match(await res.text(), /Orqis Relay/);
});
