# Development

## Commands

```sh
npm ci             # dev deps only: typescript, wrangler
npm run check      # node --check on worker.js and relay.js
npm run typecheck  # tsc --noEmit, strict checkJs on src/ (domain types in types.d.ts)
npm test           # node --test test/*.test.mjs (77 assertions)
npm run build      # check + typecheck + tests; blocks deploy on failure
```

`npm run build` is the Cloudflare dashboard build command. CI runs the same command on pushes and pull requests. No test makes a network call or consumes real quota.

`npx wrangler deploy --dry-run --outdir /tmp/orqis-build` verifies that the Worker plus all `src/` modules bundle for the Workers runtime without deploying (ran successfully: 73.82 KiB / 19.91 KiB gzipped, no bindings).

## Safe development mode

`test/mocks.mjs` provides `createMockLLM` (tracks real concurrent active calls, configurable failures, quota errors and malformed output), `createMockCompute`, `createMockStorage`, sample `SOURCES` and `claimsOutput()`. `test/support.mjs` provides the fake provider used by the Battle/Worker tests. Simulate:

- provider failure: `createMockLLM({ failModels: ["openai/gpt-oss-120b"] })`
- quota exhaustion: `quota` map with `status: "EXHAUSTED"` in `createOrchestrator`
- Oracle outage: `createMockCompute({ online: false })`
- validation rework: a handler that omits a required field on the first attempt

Nothing in `src/` imports `cloudflare:workers`, so Node and Wrangler can both load the same modules.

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

## Adding things

- **New LLM provider**: add metadata to `src/domain/model-registry.js` (`PROVIDER_REGISTRY`, `MODEL_REGISTRY`, `DATE_CHECKED`) and the secret name in `src/application/credentials.js`; add the endpoint to `relay.js`'s `API` map. Update `FREE_LIMITS.md` with official docs, then extend tests. The router, guard, vault and orchestrator need no changes.
- **New compute provider**: implement the `ComputeProvider` interface (`capabilities`, `submitJob`, `getJobStatus`, `cancelJob`, `getUsage`, `health`) and pass it to `createComputeRouter({ providers })`. Never hard-code the orchestrator to a provider.
- **New skill**: SKILL.md front matter (`name`, `description`, open `license`); scripts do not run in version 1. Trust, permissions and version pins live in our database, never in the skill.
- **Schema change**: add `migrations/0002_*.sql`, document the apply command in `DEPLOYMENT.md`. Never edit tables by hand.

## Code conventions

Small cohesive modules, typed errors with classification, structured redacted events, code-written summaries, no raw HTML in markdown rendering, no gradient/glass/side-stripe UI, 44px touch targets and visible focus for the future React UI (`npx impeccable detect` currently reports no findings).
