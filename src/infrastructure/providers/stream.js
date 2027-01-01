// Streaming egress: one registered free model, one user-scoped key.
import { MODELS } from "../../../relay.js";
import { assertZeroCost } from "../../domain/cost-policy.js";
import { PolicyViolationError } from "../../domain/errors.js";

const API = {
  groq: ["https://api.groq.com/openai/v1/chat/completions"],
  openrouter: ["https://openrouter.ai/api/v1/chat/completions"],
  gemini: ["https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"],
};

/** Turn chat turns with local attachments into provider content parts.
 * @param {{ role?: string, content?: string, attachments?: { name?: string, text?: string, dataUrl?: string }[] }[]} messages
 */
export function toProviderMessages(messages) {
  return messages.map((m) => {
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    const files = atts.filter((a) => typeof a.text === "string").map((a) => `File: ${a.name ?? "attachment"}\n${String(a.text).slice(0, 100_000)}`);
    const text = [String(m.content ?? ""), ...files].filter(Boolean).join("\n\n").slice(0, 500_000);
    const images = atts.filter((a) => typeof a.dataUrl === "string" && a.dataUrl.startsWith("data:image/"));
    if (!images.length) return { role: m.role ?? "user", content: text };
    return { role: m.role ?? "user", content: [
      { type: "text", text },
      ...images.map((i) => ({ type: "image_url", image_url: { url: i.dataUrl } })),
    ] };
  });
}

/** @param {{ model: { id: string, model: string, provider: string, effort: boolean, freeTier: true }, messages: any[], effort?: string, credentials: Record<string,string>, fetchImpl?: typeof fetch }} input */
export async function askStream(input) {
  const m = input.model;
  const descriptor = MODELS.find((x) => x.id === m.id);
  if (!descriptor || descriptor.model !== m.model || descriptor.p !== m.provider || !API[m.provider]) throw new PolicyViolationError("Model is not in the free registry");
  assertZeroCost({ provider: m.provider, freeTier: m.freeTier, requiresPayment: false, cost: 0 });
  const key = input.credentials[m.provider];
  if (!key) throw new PolicyViolationError("No credential configured for this provider by this user");
  const body = { model: m.model, messages: toProviderMessages(input.messages), stream: true, max_tokens: 2000 };
  if (m.effort && input.effort) body.reasoning_effort = input.effort;
  if (m.provider === "openrouter") body.provider = { max_price: { prompt: 0, completion: 0 } };
  const res = await (input.fetchImpl ?? fetch)(API[m.provider][0], {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`Provider stream failed: HTTP ${res.status}`);
  if (!res.body) throw new Error("Provider returned no stream");
  return res.body;
}

/** Keeps `<think>...</think>` out of the UI even when split across chunks. */
export function createThinkStripper() {
  let inThink = false, pending = "";
  return (/** @type {string} */ chunk) => {
    let text = pending + chunk;
    pending = "";
    /** @type {string} */
    let out = "";
    while (text.length) {
      if (inThink) {
        const end = text.toLowerCase().indexOf("</think>");
        if (end < 0) { pending = text.slice(-8); return out; }
        text = text.slice(end + 8);
        inThink = false;
        continue;
      }
      const start = text.toLowerCase().indexOf("<think");
      if (start >= 0) {
        out += text.slice(0, start);
        text = text.slice(start);
        const close = text.indexOf(">");
        if (close < 0) { pending = text; return out; }
        text = text.slice(close + 1);
        inThink = true;
        continue;
      }
      // Hold a possible partial tag at the end.
      const lastLt = text.lastIndexOf("<");
      if (lastLt >= 0 && "</think>".startsWith(text.slice(lastLt).toLowerCase().slice(0, 8)) === false && "<think".startsWith(text.slice(lastLt).toLowerCase())) {
        pending = text.slice(lastLt);
        out += text.slice(0, lastLt);
        return out;
      }
      out += text;
      return out;
    }
    return out;
  };
}

/** Provider SSE -> our compact SSE, with a final done frame. */
export function toEventStream(upstream, { encoder = new TextEncoder() } = {}) {
  const strip = createThinkStripper();
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            controller.enqueue(encoder.encode('data: {"done":true}\n\n'));
            controller.close();
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n");
          buffer = frames.pop() ?? "";
          for (const line of frames) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") { controller.enqueue(encoder.encode('data: {"done":true}\n\n')); controller.close(); return; }
            let delta = "";
            try { delta = JSON.parse(payload).choices?.[0]?.delta?.content ?? ""; } catch { /* ignore malformed frame */ }
            const clean = strip(delta);
            if (clean) { controller.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: clean })}\n\n`)); return; }
          }
        }
      } catch (e) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: "Stream interrupted" })}\n\n`));
        controller.close();
      }
    },
    cancel() { reader.cancel().catch(() => {}); },
  });
}
