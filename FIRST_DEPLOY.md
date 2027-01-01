# First deploy and real-API test (Phase A)

This is the part only you can do, from iPad Safari. I have not deployed this Worker, and I have not called any real model API: no Cloudflare credentials or API keys exist in this workspace. Everything below is untested until you run it.

## 1. Import the repo (Cloudflare dashboard in Safari)

1. Open the Cloudflare dashboard, **Workers & Pages** → **Create**.
2. Choose **Import a repository** / connect GitHub, pick `elbfbt/Orqis-Relay`, branch `arena/d1098835-orqis-relay`.
3. Framework preset: none. Build command: `npm run build` (checks, typecheck, tests, then `vite build` into `dist/client`; a failing test blocks the deploy). If a deploy command is offered, leave it as `npx wrangler deploy` so the `ASSETS` binding in `wrangler.jsonc` is used.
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

1. Sign in with `APP_PASSWORD` on the React app's sign-in screen. **Settings → AI providers** should list "Your API key" for any Worker secret that is set (`GROQ_API_KEY` etc.). If nothing is configured, the app says "Configure your AI provider to begin" — the secrets did not reach this version, or the friend needs to add their own key.
2. In **Chat**, open the grouped model picker and choose exactly one model. Only configured providers' models appear. Effort appears only for the three Groq models (no fake slider). Send `Reply with the single word OK.` and expect a streamed answer. Save history should then appear under **Saved history**.
3. On a vision model (`qwen`), attach a small image and ask what it shows; on any model, attach a small `.txt`, `.pdf` or `.docx` and ask about its contents. Files are read in the browser; only this turn's text or image is sent.
4. Go to **Battle** and choose **two** models. **Run battle** stays disabled with a reason until two are chosen. Send `Which is bigger, 9.9 or 9.11? Explain briefly.` Expect a "Battle ran" pill, the call count (about 5), the judge, and **Show the argument** with opening answers and challenge/revision entries. Do not treat "Battle did not complete" as a successful battle.
5. Tell me the exact error text for any model, file or Battle that fails, and I will fix it.

Battle has no search step, so it tests reasoning, not facts, and models can share a mistake; the page says so. The old inline HTML page remains as a fallback only when the Worker has no `ASSETS` binding (used by local tests).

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
- `npm run build`: syntax checks, strict TypeScript checking of `src/` and `web/src/`, 95 assertions (including markdown sanitisation, streaming, file handling, registry, saved chats and ASSETS routing) using fake model replies only, then `vite build`. `npx impeccable detect` reports no findings; `wrangler deploy --dry-run` bundled with one `ASSETS` binding.
- Official Cloudflare, Oracle, Groq, OpenRouter, Gemini and Tavily free-limit pages were fetched and recorded in `FREE_LIMITS.md`.

Not run: Cloudflare deploy, real API calls, `spike/`, the React UI in iPad Safari against a live Worker (only its local labelled mock preview was exercised here).
