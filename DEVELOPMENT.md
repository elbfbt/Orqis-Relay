# Development

## Commands

```sh
npm ci             # React, Vite, zod, pdfjs-dist, mammoth, typescript, wrangler
npm run check      # node --check on worker.js and relay.js
npm run typecheck  # tsc --noEmit, strict checkJs on src/ and web/src/
npm test           # node --test test/*.test.mjs (100 assertions)
npm run build:ui   # vite build -> dist/client (Workers static assets)
npm run dev        # local/live-preview Vite server with a labelled mock API
npm run build      # check + typecheck + tests + vite build; blocks deploy on failure
```

`npm run build` is the Cloudflare dashboard build command. CI runs the same command on pushes and pull requests. No test makes a network call or consumes real quota.

`npx wrangler deploy --dry-run --outdir /tmp/orqis-build-ui` verifies that the Worker plus all `src/` modules bundle for the Workers runtime without deploying (ran successfully: 82.44 KiB / 21.93 KiB gzipped, one `ASSETS` binding, 8 files read from `dist/client`). `npm run dev` serves a dev-only mock API whose responses carry `preview: true`; the UI labels that state so mock data is never mistaken for production state. The mock middleware is `apply: "serve"` only and is never included in a build.

## Safe development mode

`test/mocks.mjs` provides `createMockLLM` (tracks real concurrent active calls, configurable failures, quota errors and malformed output), `createMockCompute`, `createMockStorage`, sample `SOURCES` and `claimsOutput()`. `test/support.mjs` provides the fake provider used by the Battle/Worker tests. Simulate:

- provider failure: `createMockLLM({ failModels: ["openai/gpt-oss-120b"] })`
- quota exhaustion: `quota` map with `status: "EXHAUSTED"` in `createOrchestrator`
- Oracle outage: `createMockCompute({ online: false })`
- validation rework: a handler that omits a required field on the first attempt

Nothing in `src/` imports `cloudflare:workers`, so Node and Wrangler can both load the same modules. `.env.example` deliberately contains no provider key names, and no test credential is read from `process.env`: fake keys are passed explicitly to adapters or into the in-memory vault so they can never become production `env` secrets.

## Test map

| File | Covers |
| --- | --- |
| `battle.test.mjs`, `worker.test.mjs`, `free-models.test.mjs` | Baseline Battle guarantees, routes, auth, $0 rules |
| `byok.test.mjs` | Key A/Key B isolation, sessions, vault encryption, run/file ownership |
| `cost-policy.test.mjs` | Hard billing guard, free-only router, privacy, failover, queue |
| `workflow.test.mjs` | DAG validation, concurrency, dependencies, state machine, error classes |
| `validation.test.mjs` | Schema/completeness/source/number gates, rework, exhaustion |
| `orchestrator.test.mjs` | Real `Promise.all` concurrency, events, rework, failure, quota, cancellation |
| `compute.test.mjs` | Compute adapters, signed Oracle requests, reservations, capacity queueing |
| `skills-security.test.mjs`, `ssrf.test.mjs` | Skill trust/permissions, SSRF, redirects, size caps |
| `api.test.mjs` | BYOK API round-trip, run events/replay, cross-user isolation |
| `ui.test.mjs` | Sanitised markdown, think-stripping, SSE conversion, attachments, client zod schemas, ASSETS routing |
| `ui-api.test.mjs` | Registry metadata, user-scoped saved chats, streaming egress and refusals |
| `byok-production.test.mjs` | Strict BYOK audit: global keys ignored, clear "configure your provider" errors, A/B keys, removal, no key leakage |

## Adding things

- **New LLM provider**: add metadata to `src/domain/model-registry.js` (`PROVIDER_REGISTRY`, `MODEL_REGISTRY`, `DATE_CHECKED`), the endpoint to `relay.js`'s `API` map and to `API` in `src/infrastructure/providers/stream.js`, and the choice in Settings → AI providers. There is no secret name to add: keys are supplied by each user at runtime. The UI reads `/api/registry`, so it needs no new model list. Update `FREE_LIMITS.md` with official docs, then extend tests. The router, guard, vault and orchestrator need no changes.
- **New compute provider**: implement the `ComputeProvider` interface (`capabilities`, `submitJob`, `getJobStatus`, `cancelJob`, `getUsage`, `health`) and pass it to `createComputeRouter({ providers })`. Never hard-code the orchestrator to a provider.
- **New skill**: SKILL.md front matter (`name`, `description`, open `license`); scripts do not run in version 1. Trust, permissions and version pins live in our database, never in the skill.
- **Schema change**: add `migrations/0002_*.sql`, document the apply command in `DEPLOYMENT.md`. Never edit tables by hand.

## Code conventions

Small cohesive modules, typed errors with classification, structured redacted events, code-written summaries, no raw HTML in markdown rendering, no gradient/glass/side-stripe UI, 44px touch targets and visible focus in the React UI (`npx impeccable detect` reports no findings).
