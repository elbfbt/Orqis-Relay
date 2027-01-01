# Orqis Relay

A zero-cost multi-agent orchestration platform where **application code is the manager** and free LLM providers are interchangeable workers. It is not a chatbot, an OpenRouter frontend or a prompt playground.

- **Cloudflare is the control plane**: UI/API, authentication, orchestration, workflow state, D1 metadata, events, provider routing and the hard cost guard.
- **LLM providers reason**: Groq, OpenRouter free models and Gemini free tier, selected from one allowlisted registry with `max_price: 0` and `ZERO_COST_MODE = true` enforced in the backend.
- **Compute providers are interchangeable**: a generic `ComputeProvider` interface with a lightweight Cloudflare adapter, a disabled-by-default Oracle adapter and an Instinct placeholder. Oracle Always Free cannot be required under the current no-card rules (see `ARCHITECTURE.md`).
- **BYOK**: the owner and a trusted friend each use their own provider keys. There is no global pool of user credentials; session-only keys are the default and persistent ones are AES-GCM ciphertext under a Worker secret. No key reaches the browser, logs, events, agents or skills.

## What works today

The baseline Worker still serves chat and a real Battle (independent answers, mutual challenges, anonymous judge), now with user-scoped credential resolution, signed HttpOnly sessions, BYOK endpoints, a DAG scheduler/state machine, validation and rework, structured replayable events, a compute router with resource reservations, skill manifest scanning, SSRF checks and a hard billing guard. 77 assertions run in `npm run build`; all use mocks, no real API calls.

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

1. Cloudflare dashboard → Workers & Pages → import this repo, build command `npm run build`, stay on Workers Free.
2. Add secrets `APP_PASSWORD`, `SESSION_SECRET`, `GROQ_API_KEY` (plus optional ones in `DEPLOYMENT.md`). No card, no billing account.
3. Run the real-API checklist in `FIRST_DEPLOY.md`; report any exact error text.

Status: Phases A (import/deploy prep, merged) and the backend foundation of the master spec. **No Cloudflare deploy, real provider call, D1 binding, React UI or Oracle VM has been tested from this workspace.** Phase B (React app per `design/`) is next; `design/` files are visual reference mockups, not app code.
