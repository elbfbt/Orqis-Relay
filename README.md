# Orqis Relay

A zero-cost multi-agent orchestrator on Cloudflare Workers Free. Only registered free models can be called; paid models are locked off.

- `ORQIS_RELAY_PROMPT.txt` — the build prompt and the exact baseline source files (checksums verified).
- `FIRST_DEPLOY.md` — the iPad Safari deploy steps, secrets, and the real-API test checklist.
- `FREE_LIMITS.md` — free-tier limits verified against official pages on 1 January 2027.
- `worker.js`, `relay.js` — text chat and Battle with password login and the free-model registry.
- `test/` — assertions for Battle, Worker routes and the $0 rules. `npm run build` runs them; a failure blocks the deploy.
- `design/` — five visual reference screens (design-canvas mockups, not app code).
- `spike/` — optional throwaway Worker that measures Durable Object CPU on the Free plan.

Status: Phase A (import and deploy preparation). No deploy and no real API calls have been made from this workspace.
