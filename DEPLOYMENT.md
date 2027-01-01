# Deployment

The owner deploys entirely from GitHub and browser dashboards (iPad Safari). No local computer, Docker or CLI is required. No account id, token, database id, OCID or IP is present in source: insert those values only in the dashboard.

## Cloudflare (control plane) — do this first

1. Cloudflare dashboard → **Workers & Pages** → **Create** → import `elbfbt/Orqis-Relay`.
2. Build command: `npm run build` (syntax checks, `tsc --noEmit`, 100 assertions, then `vite build`; a failure blocks the deploy). `wrangler.jsonc` serves the resulting `dist/client` through the `ASSETS` binding, so the deploy command must remain `npx wrangler deploy` (or the dashboard's equivalent that uses the config). Framework preset: none. Do not use a Pages-style `assets-only` deploy: the Worker serves the API on the same origin.
3. Stay on **Workers Free**. Do not add a card, Workers Paid, a spending-limit upgrade, R2, Workflows or Containers.
4. Worker → **Settings** → **Variables and Secrets**, add as **Secret**:

   | Name | Required | Purpose |
   | --- | --- | --- |
   | `APP_PASSWORD` | Yes | Owner login. |
   | `SESSION_SECRET` | Yes | Signs the HttpOnly same-site session cookie. Long random value. |
   | `GUEST_PASSWORD` | Optional | Separate password for a trusted friend. |
   | `CREDENTIAL_ENCRYPTION_KEY` | Optional | Enables AES-GCM encrypted persistent BYOK credentials in D1. Without it BYOK is session-only. |
   | `ORACLE_COMPUTE_ENDPOINT`, `ORACLE_SERVICE_TOKEN` | Optional | Only for the disabled-by-default Oracle compute adapter. |

5. **Do not** add any LLM provider key as a Worker secret (`GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or similar). Orqis Relay is strictly BYOK: no `env` provider key is read by the app. If one exists by accident it is ignored, never used as a fallback. Provider keys are added per user inside the app after login.
6. Deploy the new version. Open `https://<worker>.workers.dev`, sign in with `APP_PASSWORD`, then add your own provider keys under **Settings → AI providers**; run the real-API checklist in `FIRST_DEPLOY.md`.

## BYOK behaviour after deploy

- Owner: after logging in, **Settings → AI providers** (`/api/providers`) can add their own key; `Add Provider` with `persist: true` stores AES-GCM ciphertext in D1 (requires `CREDENTIAL_ENCRYPTION_KEY`). Default is **session-only**: the key lives in server-side isolate memory with a 12-hour TTL and is never in a cookie, localStorage, log, event or prompt.
- Friend: logs in with `GUEST_PASSWORD`, gets their own session identity, sees "Configure your AI provider to begin", adds their key for the session, and uses only their own quota. Each request is resolved through that user's session → their own vault entries → the provider adapter → their provider account.
- With no user key configured, `/api/chat`, `/api/chat/stream` and `/api/runs` (POST) return `400 PROVIDER_NOT_CONFIGURED` with **"Configure your AI provider to begin."**; `/api/models`, `/api/registry` and `/api/providers` return empty lists. No global or other user's key fills the gap.
- Remove credentials afterward with `DELETE /api/providers/:provider` (or log out; session-only credentials expire with the isolate). Subsequent provider requests then fail with `PROVIDER_NOT_CONFIGURED`, not a fallback.

## D1 (optional, migration-based)

`migrations/0001_init.sql` creates the relational schema with `user_id` ownership, indexes and foreign keys. It is **not wired yet**, because no real database id exists and none is fabricated.

When the owner creates a D1 database in the dashboard:

1. Workers & Pages → **D1** → **Create**, note the database name/id (keep it in the dashboard, not in chat).
2. Worker → **Settings** → **Bindings** → add a D1 binding named `DB`.
3. Apply the migration with Wrangler (requires a Cloudflare API token, e.g. from a browser-based dev environment): `npx wrangler d1 execute <DB_NAME> --remote --file=migrations/0001_init.sql`. The `d1Store(env.DB)` adapter then becomes active automatically; nothing else needs editing.
4. Documented backup strategy (not implemented): export the D1 database with `wrangler d1 export`, keep Cloudflare's Time Travel (7 days on Free), and store the export outside the repo. Recovery = restore into a new database and re-point the `DB` binding. **No automated backup system exists yet.**

## Oracle (optional, currently blocked by the zero-cost rules)

Official Oracle docs (checked 1 January 2027) require a credit/debit card at signup and include a $300/30-day trial; Pay As You Go bills usage above Always Free limits. That conflicts with "$0 forever, no credit card, no billing account" and "no Docker". Therefore:

- The `oracleComputeProvider` is **disabled by default**; `health()` reports `UNKNOWN`, `submitJob()` fails fast.
- To enable it in a future version the owner must explicitly change the cost policy, then supply `ORACLE_COMPUTE_ENDPOINT` (HTTPS), `ORACLE_SERVICE_TOKEN`, and the intended free envelope. Oracle's Always Free ARM allowance is 2 OCPUs / 12 GB RAM, 200 GB block storage (1,500 OCPU-hours + 9,000 GB-hours per month) — see `FREE_LIMITS.md`. Always use ARM64-compatible images; no x86-only binaries.
- No VM, Docker image, systemd unit, firewall rule, reverse proxy or OCID exists in this repo. Do not create an autoscaling configuration.
- Request shape when enabled is an asynchronous `submit job → job id → status events → completion artifact`; HMAC-signed with timestamp and job id, HTTPS only, and the endpoint must verify the signature and replay window. A long-running job must never hold a Worker request open.

## GitHub Actions

`.github/workflows/ci.yml` runs `npm ci && npm run build` on pushes and pull requests using free public-repo minutes. It uses no secrets and does not deploy.

## Health

`GET /api/health` (authenticated) reports `zeroCostMode`, configured provider ids, compute health and the infrastructure cost display. It never reports a key or an account id.
