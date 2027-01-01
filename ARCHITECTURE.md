# Architecture

## Assessment of the existing repository (before this increment)

| Area | What existed | Gap |
| --- | --- | --- |
| Framework | None: `worker.js` serves one inline HTML page and three API routes; `relay.js` holds the free-model list and Battle algorithm. `wrangler.jsonc` points at `worker.js`. | No React/Vite frontend, no D1, no Durable Objects, no domain layer. |
| Working features | Password header auth (`x-app-password`), `/api/models`, `/api/chat` (chat + real Battle with independent answers, challenges, anonymous judge), `max_price: 0` for OpenRouter, effort only on Groq models, `<think>` stripping. | Preserved unchanged in behaviour. |
| Tests | 21 assertions (`node --test`) with fake model replies, syntax checks in `npm run build`. | No orchestrator, quota, isolation, compute or skills tests. |
| Deploy | `npm run build` runs checks and tests; dashboard build command documented. | No migrations, no D1 binding (no database id exists yet). |
| Security problems | Every authenticated caller used the *owner's* global Worker secrets; password sent in a header on every request; no rate limit; no ownership on any record. | Fixed by the BYOK/session increment below. |

No functioning feature was deleted or rewritten wholesale. `relay.js` gained a user-scoped credential argument and an egress registration guard; `worker.js` gained authentication and API delegation around the same page and routes.

## Conflict resolution (the build prompt's rules override everything)

The master specification asks for Oracle Cloud Always Free as the compute plane, Docker/systemd on a VM, and browser/Python workloads. The project's overriding rules say: **$0 forever, no credit card, no billing account, no Docker, no local computer, everything via GitHub + Cloudflare dashboard, secrets only in Cloudflare Worker secrets**, and explicitly exclude Containers and R2.

Official docs checked on 1 January 2027: Oracle's Free Tier FAQ says a **credit or debit card is required for identity verification**, and signup includes a **US$300 / 30-day trial**; Oracle's Always Free page allows an account to be upgraded to Pay As You Go where "Oracle doesn't charge for Always Free resources after you upgrade, and will only charge you for resource usage above the Always Free limits". That is an automatic-billing risk, so Oracle cannot be a required dependency under the current rules. See `FREE_LIMITS.md`.

Therefore this increment implements the **ComputeProvider abstraction and capability-aware router** (with Cloudflare, Oracle and Instinct adapters), but the Oracle adapter is **disabled by default and inert without an endpoint/token**. No VM, Docker file, systemd unit, OCID or IP is created or invented. Enabling it is an explicit owner decision that changes the cost policy, not something this code does silently. The architecture remains fully functional with only Cloudflare.

## Layered structure

```
src/
  domain/            types.d.ts, cost-policy, model-registry, events, agent-state,
                     workflow (DAG + pure scheduler), validation, skills, url-safety, errors
  application/       credentials (BYOK), router (LLM), compute (plane), orchestrator
  infrastructure/    cloudflare/ (session, credential-vault), providers/ (LLM adapter),
                     database/ (memory + D1 adapter, migrations/)
  api/               routes.js (UI -> API -> orchestrator -> adapters)
  infrastructure/providers/stream.js  one streaming egress for registered free models
  infrastructure/database/memory-chat-store.js  saved chats behind a repository interface
web/                 index.html, src/App.tsx, pages/, components/, lib/, styles.css
vite.config.js       Vite build into dist/client + dev-only labelled mock API
worker.js            entry point, ASSETS binding and baseline fallback page
relay.js             existing egress function and Battle algorithm
```

The domain/application layers have no Cloudflare imports. `worker.js` is the only Worker entry point; Wrangler bundles it and serves `dist/client` through the `ASSETS` binding. The React app talks only to `/api/*` (same origin, signed cookie), never to a provider or D1 directly. Keys stay in the Worker.

## Execution architecture

```
                            Orqis Relay
                                 |
                      Cloudflare (control plane)
             UI / API / auth / orchestrator / scheduler
             D1 (metadata, state, events) / provider router
                                 |
             user-scoped provider router + hard billing guard
                    |                    |                  |
              User A key A         User B key B       (no global pool)
                    \________ free LLM providers _______/
                                 |
                        compute router (optional)
              Cloudflare (light) | Oracle (disabled) | Instinct (placeholder)
                                 |
                         queue when no free capacity
```

`Cloudflare controls. LLM providers reason. Orqis coordinates.` Compute providers are interchangeable behind `ComputeProvider`; no Northflank-specific assumption exists in core code.

## Code is the manager

- `workflow.js` validates the DAG (cycles, unknown dependencies/skills/tools, 8-task cap), computes topological order and exposes a **pure** `schedule()` that gates tasks on `PASSED` dependencies and a concurrency cap of 3.
- `agent-state.js` has an explicit transition table; invalid transitions throw. Spec vocabulary (`QUEUED`, `VALIDATING`, `COMPLETED`) and build-prompt vocabulary (`PENDING`, `CHECKING`, `PASSED`) are aliased.
- `validation.js` performs schema, completeness, source (quote on page, fetched this run), number-matching and official-source gates; `reworkDecision()` retries only failed fields and marks `UNRESOLVED` at the cap.
- `orchestrator.js` executes independent tasks in one real `Promise.all` batch, emits structured events with code-written summaries, and synthesises only from passed claim IDs. A step id (`task:attempt:step`) prevents double recording.
- Events are lightweight: `seq`, `ts`, `runId`, `type`, `taskId`, `summary`, optional scalar `data`; `redact()` strips key patterns and secret-shaped fields. Replay is `seq > afterSeq`.

## Shared workspace

`Run` holds objective, plan, tasks, events, claims, sources (metadata), validation results, unresolved issues and final synthesis. Agents receive only `{objective, goal, require, skills, dependencies' passed claims, retryOnly}`; never the whole history, never a key. Artifacts are referenced by id, not embedded in events.

## Zero-cost infrastructure audit (checked 1 January 2027)

| Component | Provider | Free? | Requires card? | Can exceed free tier? | Auto billing? | Hard cap available? | Purpose |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Worker + static assets | Cloudflare Workers Free | Yes (100k req/day, 10 ms CPU) | No | Yes (daily limit then error 1027) | No | Yes (daily limit fails closed by default) | UI, API, orchestration |
| D1 (migrations prepared, binding not wired) | Cloudflare D1 Free | Yes (5M reads, 100k writes/day, 5 GB/account, 500 MB/DB) | No | Yes (quota stops writes) | No | Yes | Metadata/state/events |
| Durable Objects (future RunDO/GovernorDO) | Cloudflare DO Free | Yes (100k req, 13k GB-s/day) | No | Yes | No | Yes | Stateful coordination |
| LLM providers | Groq / OpenRouter / Gemini free tiers | Yes, per `FREE_LIMITS.md` | No | Yes (rate limits) | No unless account upgraded | Yes (`max_price: 0`, registry allowlist) | Reasoning |
| Oracle compute adapter | Oracle Always Free | Yes | **Yes** | Yes | **Yes, on Pay As You Go** | Partly (compartment quotas) | Optional, disabled by default; blocked by the no-card rule |
| Instinct / Northflank | — | n/a | n/a | n/a | n/a | n/a | Interface placeholder only, never required |
| R2 | Cloudflare R2 | 10 GB-month free | Yes (payment method) | Yes | Yes | No hard zero cap | **Not used** (excluded by project rules) |
| GitHub Actions | GitHub | Free for public repo | No | Yes (minutes) | No | Yes (workflow scope) | Tests only |

No dependency can silently become paid: `ZERO_COST_MODE` is a constant, `hardBillingGuard()` rejects paid/exhausted resources with `queue`, every model comes from the registry, and OpenRouter always receives `max_price: 0`.

## Status by phase

| Master spec phase | State |
| --- | --- |
| 1 Foundation (frontend, D1, auth, chat, run model, agent model, workflow engine, events, provider abstraction, ZERO_COST_MODE) | Backend foundation + signed sessions + **strict BYOK** (no Worker-level provider secret is ever read) + domain/orchestrator/events/cost guard + React/Vite frontend (Chat, Battle, Runs, Settings) implemented and tested. D1 binding still **not** wired; saved chats use a per-isolate repository. |
| 2 Multi-agent execution | Engine implemented with mocks and tested (concurrency, dependencies, validation, rework, synthesis, events, quota, cancellation). Live feed is `/api/events/:runId`; the Runs dashboard shows real task states, a timeline of replayed events and "Couldn't verify" gaps. |
| 3 Oracle | ComputeProvider abstraction, router, reservations, health and a signed-but-disabled Oracle adapter implemented and tested. No VM provisioned (conflict above). |
| 4 Skills | SKILL.md parsing, license/trust scan, permissions and assignment implemented and tested. Installation UI and GitHub fetching are not built. |
| 5 Advanced tools | SSRF-protected URL checking implemented and tested; search/PDF/Python/browser execution not built. |
| 6 Advanced UI | Not built (visual workflow editor is a later phase); the four core screens are built now. |

Credential flow in production: signed session → `resolveCredentials()` (this user's vault entries only) → `available()`/`ask()`/`battle()`/`askStream()`/`createUserLLMProvider()` → that user's provider account. `env` is not a credential source; with no user key, provider requests fail with `PROVIDER_NOT_CONFIGURED` before any egress. A global provider secret left in the dashboard is inert.

The `web/src/lib/markdown.ts` renderer escapes all source text and emits only a fixed tag set; streamed `<think>` blocks are removed server-side and again in the client. `npx impeccable detect` reports no findings.

Untested: any real provider call, Cloudflare deploy, D1 binding/migrations against a real database, the React UI in iPad Safari against a live Worker, and any Oracle job against a real VM. The UI was built and its local mock preview was exercised here.
