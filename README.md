# Orqis Relay

A zero-cost multi-agent orchestration platform where **application code is the manager** and free LLM providers are interchangeable workers. It is not a chatbot, an OpenRouter frontend or a prompt playground.

- **Cloudflare is the control plane**: UI/API, authentication, orchestration, workflow state, D1 metadata, events, provider routing and the hard cost guard.
- **LLM providers reason**: Groq, OpenRouter free models and Gemini free tier, selected from one allowlisted registry with `max_price: 0` and `ZERO_COST_MODE = true` enforced in the backend.
- **Compute providers are interchangeable**: a generic `ComputeProvider` interface with a lightweight Cloudflare adapter, a disabled-by-default Oracle adapter and an Instinct placeholder. Oracle Always Free cannot be required under the current no-card rules (see `ARCHITECTURE.md`).
- **Strict BYOK**: the owner and a trusted friend each use their own provider keys. No Worker-level provider secret is read anywhere; a global key, if present by accident, is ignored. With no user key configured, provider requests fail with "Configure your AI provider to begin." Session-only keys are the default and persistent ones are AES-GCM ciphertext under a Worker secret. No key reaches the browser, logs, events, agents or skills.

## What works today

The baseline Worker still serves chat and a real Battle (independent answers, mutual challenges, anonymous judge) under a React/Vite app: Chat with a grouped capability-aware model picker, effort only where supported, streaming answers, file/image attachments, saved history and sanitised markdown; Battle with call count, judge and the argument; a Run dashboard with task states and event replay; and Settings for user-owned provider keys and the $0.00 cost panel. Behind it: signed HttpOnly sessions, BYOK endpoints, a DAG scheduler/state machine, validation and rework, structured replayable events, a compute router with resource reservations, skill manifest scanning, SSRF checks and a hard billing guard. 100 assertions run in `npm run build`, which also builds the UI; all use mocks, no real API calls.

## Docs

| File | Contents |
| --- | --- |
| `ARCHITECTURE.md` | Repository assessment, conflict resolution, layers, diagrams, zero-cost audit, phase status |
| `DEPLOYMENT.md` | iPad/browser deploy steps, secrets, migrations, optional Oracle, backups, CI |
| `SECURITY.md` | Secrets, BYOK isolation, sessions/CSRF, SSRF, compute isolation, known limitations |
| `DEVELOPMENT.md` | Commands, mocks, test map, extension points |
| `FREE_LIMITS.md` | Free allowances verified against official pages on 1 January 2027 |
| `FIRST_DEPLOY.md` | Phase A deploy + real-API test checklist |

## Setup (short version)

1. Cloudflare dashboard → Workers & Pages → import this repo, build command `npm run build` (checks, typecheck, tests, then `vite build` into `dist/client`, served as Worker static assets), stay on Workers Free.
   To inspect the UI without a Worker or keys: `npm run dev` on a computer, or the live preview in this workspace; responses carry `preview: true` and the app labels them as local mock data.
2. Add Worker secrets `APP_PASSWORD` and `SESSION_SECRET` (plus optional non-provider ones in `DEPLOYMENT.md`). **Do not add any LLM provider API key as a Worker secret.** No card, no billing account.
3. Sign in and add your own provider keys in **Settings → AI providers**.
4. Run the real-API checklist in `FIRST_DEPLOY.md`; report any exact error text.

Status: Phase A (import/deploy prep), the backend foundation and Phase B (React app per `design/`) are built and tested locally. **No Cloudflare deploy, real provider call, D1 binding, Durable Object or Oracle VM has been tested from this workspace.** Next: Governor/registry/quota panel, then the full engine on a mock model. `design/` files are visual reference mockups, not app code; the built app is in `web/`.
