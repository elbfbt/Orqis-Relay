import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Dev-only mock API so the UI can be inspected in a browser without a Worker,
 * keys, or real quota. Responses carry `preview: true` and the UI labels them.
 * This is never part of a deploy (`vite build` does not include middleware).
 */
function previewApi() {
  const models = [
    { id: "oss120", name: "GPT-OSS 120B (Groq)", provider: "groq", effort: true, vision: false, trainsOnData: false, context: 131072, limits: { rpm: 10, rpd: 100 }, dateChecked: "2027-01-01" },
    { id: "qwen", name: "Qwen 3.8 27B (Groq)", provider: "groq", effort: true, vision: true, trainsOnData: false, context: 131072, limits: { rpm: 10, rpd: 100 }, dateChecked: "2027-01-01" },
    { id: "oss20", name: "GPT-OSS 20B (Groq)", provider: "groq", effort: true, vision: false, trainsOnData: false, context: 131072, limits: { rpm: 10, rpd: 100 }, dateChecked: "2027-01-01" },
    { id: "orfree", name: "Free router (OpenRouter)", provider: "openrouter", effort: false, vision: false, trainsOnData: false, context: 0, limits: { rpm: 20, rpd: 50 }, dateChecked: "2027-01-01" },
    { id: "gemini", name: "Gemini 3.8 Flash (learns from prompts)", provider: "gemini", effort: false, vision: true, trainsOnData: true, context: 0, limits: null, dateChecked: "2027-01-01" },
  ];
  const chats = new Map();
  const send = (res, data, status = 200) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(data)); };
  return {
    name: "orqis-preview-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const p = url.pathname;
        if (!p.startsWith("/api/")) return next();
        let body = {};
        if (req.method === "POST") {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
        }
        if (p === "/api/auth/session") return send(res, { userId: "preview", role: "guest", zeroCostMode: true, preview: true, infrastructureSpend: "$0.00" });
        if (p === "/api/models") return send(res, { models, preview: true });
        if (p === "/api/providers") return send(res, { providers: [], costDisplay: { infrastructureSpend: "$0.00" }, preview: true });
        if (p === "/api/registry") return send(res, { models, providers: [{ id: "groq" }, { id: "openrouter" }, { id: "gemini" }], dateChecked: "2027-01-01", preview: true });
        if (p === "/api/health") return send(res, { status: "ok", zeroCostMode: true, providers: [], compute: { cloudflare: "ONLINE", oracle: "UNKNOWN" }, costDisplay: { infrastructureSpend: "$0.00" }, preview: true });
        if (p === "/api/chats" && req.method === "GET") return send(res, { chats: [...chats.values()], preview: true });
        if (p === "/api/chats" && req.method === "POST") {
          const id = "preview-chat-" + (chats.size + 1);
          const chat = { id, title: String(body.title ?? "New chat").slice(0, 80), messages: body.messages ?? [], updatedAt: Date.now() };
          chats.set(id, chat);
          return send(res, { ...chat, preview: true });
        }
        if (p.startsWith("/api/chats/") && req.method === "DELETE") { chats.delete(p.split("/").pop()); return send(res, { ok: true, preview: true }); }
        if (p === "/api/runs" && req.method === "GET") return send(res, { runs: [], preview: true });
        if (p === "/api/events/") return send(res, { events: [], preview: true });
        if (p === "/api/chat/stream" && req.method === "POST") {
          res.statusCode = 200;
          res.setHeader("content-type", "text/event-stream; charset=utf-8");
          res.setHeader("cache-control", "no-cache");
          const text = "Mock preview reply. No model was called and no quota was used. Connect this build to the Cloudflare Worker with real keys to get a real answer.";
          for (const word of text.split(" ")) { res.write(`data: ${JSON.stringify({ delta: word + " " })}\n\n`); }
          res.write(`data: ${JSON.stringify({ done: true, preview: true })}\n\n`);
          return res.end();
        }
        if (p === "/api/chat" && req.method === "POST") return send(res, { answer: "Mock preview reply (no model called).", battled: false, calls: 0, preview: true });
        return send(res, { error: "Not available in preview mode" }, 501);
      });
    },
  };
}

export default defineConfig({
  root: "web",
  plugins: [react(), previewApi()],
  build: { outDir: "../dist/client", emptyOutDir: true },
  // Arena preview host is not localhost; dev-only allowlist for the live preview.
  server: { host: "0.0.0.0", port: 5173, strictPort: true, allowedHosts: true },
});
