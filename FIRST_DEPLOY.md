# First deploy and real-API test (Phase A)

This is the part only you can do, from iPad Safari. I have not deployed this Worker, and I have not called any real model API: no Cloudflare credentials or API keys exist in this workspace. Everything below is untested until you run it.

## 1. Import the repo (Cloudflare dashboard in Safari)

1. Open the Cloudflare dashboard, **Workers & Pages** → **Create**.
2. Choose **Import a repository** / connect GitHub, pick `elbfbt/Orqis-Relay`, branch `arena/d1098835-orqis-relay`.
3. Framework preset: none. Build command: `npm run build` (this runs `node --check` and the tests; a failing test blocks the deploy). If a deploy command is offered, leave it as `npx wrangler deploy`.
4. Keep the account on **Workers Free**. Do not add a card, a billing account, or a spending-limit upgrade.
5. Tap **Deploy**.

## 2. Add secrets (Worker → Settings → Variables and Secrets)

Add each as type **Secret**, then deploy the version so it takes effect:

- `APP_PASSWORD` — long, unique; this is the login password typed in the page.
- `SESSION_SECRET` — long random value; signs the HttpOnly session cookie used by BYOK routes.
- `GROQ_API_KEY` — required for chat and Battle.
- `OPENROUTER_API_KEY` — optional; free models only, no credits purchased.
- `GEMINI_API_KEY` — optional; from a Google project with **no billing linked**.

Never paste a key into the page, a prompt, an issue, or the repo. If a key is exposed, rotate it in the provider's console and update the Worker secret.

## 3. Real-API test (the phase A acceptance test)

Open `https://<your-worker>.workers.dev` in Safari and tap through:

1. Type `APP_PASSWORD` in the password field, tap **Connect**. The model list should show only models whose key is set. If it says "No API keys set", the secrets did not reach this version.
2. For **each** model: tick exactly one, keep **Just chat**, send `Reply with the single word OK.` Expect an answer. The Effort selector should appear only for the three Groq models (no fake slider).
3. Tick **two** models. The Battle radio should become enabled and say it uses about 5 calls instead of 1. Choose **Battle**, send `Which is bigger, 9.9 or 9.11? Explain briefly.` Expect `Battle ran. Judge: ... 5 calls.` plus **Show the argument** with opening answers and challenge/revision entries. Any failure appears in the same line; do not treat "Battle did not complete" as a successful battle.
4. Tell me the exact error text for any model or Battle that fails, and I will fix it.

Note for now: Battle has no search step, so it tests reasoning, not facts, and models can share a mistake. The UI warning for that is part of a later phase.

## 4. Optional spike (do before the orchestrator phase)

`spike/` is a separate throwaway Worker with its own `wrangler.jsonc` and `package.json`. Deploy it separately from the Cloudflare dashboard (Workers & Pages → Create → import the same repo with root directory `spike`), then open its URL. It prints `n=...: request ok/FAILED | alarm ...`, which settles whether a Durable Object on Free gets 10 ms or 30 s of CPU. It has not been run.

## 5. $0 rules to keep while tapping

- No Workers Paid upgrade, no Workers AI overage, no paid OpenRouter credits, no Google billing account on the Gemini project.
- Tavily is not wired in yet; if you create an account later, leave pay-as-you-go off (1,000 credits/month, no card).
- `relay.js` sends `provider.max_price = {prompt: 0, completion: 0}` on every OpenRouter call, and `available()` only lists the five registered free models.

## BYOK smoke check (optional, after the real-API test)

`POST /api/auth/login` with `{"password": "<APP_PASSWORD>"}` returns a signed cookie. `GET /api/providers` lists configured providers as `Your API key` with an opaque reference, never a key. `POST /api/providers` with `{"provider":"groq","apiKey":"...","persist":false}` stores a session-only key; `GET /api/health` must never contain a key. See `DEPLOYMENT.md` for the friend flow.

## What was actually run here

- The extraction script on `ORQIS_RELAY_PROMPT.txt`: 14 files, every sha256 matched, committed unchanged as `Import Orqis Relay baseline`.
- `npm run build`: syntax checks, strict TypeScript checking of `src/`, plus 77 assertions across Battle, Worker, BYOK, cost policy, workflow, validation, orchestrator, compute, skills and SSRF tests, using fake model replies only.
- Official Cloudflare, Oracle, Groq, OpenRouter, Gemini and Tavily free-limit pages were fetched and recorded in `FREE_LIMITS.md`.

Not run: Cloudflare deploy, real API calls, `spike/`, `npx impeccable detect` (no React UI yet).
