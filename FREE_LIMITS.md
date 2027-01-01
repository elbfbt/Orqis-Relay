# Free limits checked on 1 January 2027

Checked because the build prompt says to verify the 31 December 2026 numbers before relying on them. Only official pages are used as sources. "Verified" means the page was fetched and read on this date; it does not mean the app has been tested against these services.

| Service | Confirmed free allowance | Official source |
| --- | --- | --- |
| Workers | 100,000 requests/day (account-wide, reset 00:00 UTC); 10 ms CPU per invocation; 50 subrequests per request; 6 simultaneous outgoing connections; 128 MB memory; static asset requests free and unlimited | https://developers.cloudflare.com/workers/platform/limits/ and https://developers.cloudflare.com/workers/platform/pricing/ |
| D1 | 5 million rows read/day; 100,000 rows written/day; 5 GB total storage per account; 10 databases; **500 MB per database on Free** | https://developers.cloudflare.com/workers/platform/pricing/ and https://developers.cloudflare.com/d1/platform/limits/ |
| Durable Objects | 100,000 requests/day; 13,000 GB-s duration/day; 5 GB storage per account on Free; SQLite-backed only on Free; 30 s CPU per invocation stated on the DO limits page, but 10 ms per invocation on the Workers Free pricing table | https://developers.cloudflare.com/workers/platform/pricing/ and https://developers.cloudflare.com/durable-objects/platform/limits/ |
| Workers AI | 10,000 Neurons/day at no charge, resets 00:00 UTC; no overage on Free; some models are paid-only | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| Groq | per model `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`: 10 RPM, 100 RPD, 8K TPM, 200K TPD; `retry-after` on 429; exact limits also on the account limits page | https://console.groq.com/docs/rate-limits |
| OpenRouter | 50 free-model requests/day without purchased credits, 1,000/day after buying at least 10 credits; `GET /api/v1/key` returns `free_model_daily_requests` (used/limit/remaining) and key usage; `openrouter/free` selects a free model | https://openrouter.ai/docs/faq and https://openrouter.ai/docs/api_reference/limits |
| Gemini API | Free tier is per project; exact RPM/TPM/RPD shown in AI Studio; free content is used to improve Google's products ("Used to improve our products: Yes" on Free Tier, "No" on Paid Tier) | https://aistudio.google.com/docs/rate-limits and https://aistudio.google.com/docs/pricing |
| Tavily | Researcher plan: 1,000 credits/month, no credit card; basic search = 1 credit, advanced = 2; pay-as-you-go must stay off, otherwise $0.008/credit | https://www.tavily.com/pricing and https://docs.tavily.com/documentation/api-credits |

## Corrections and open questions relative to the build prompt

- The "D1: 5 GB" figure is **total storage per account**, not per database: a Free D1 database is capped at 500 MB.
- The Durable Object CPU disagreement is still real: the Workers Free pricing table says 10 ms CPU per invocation, while the Durable Objects limits page says a 30 s default. Keeping CPU light and running `spike/` before building the engine remains necessary; the spike has not been deployed or run.
- OpenRouter's 20 requests/minute figure for free models was not found in the official pages read today; the official FAQ explicitly confirms 50 requests/day. Treat 20/min as an estimate until the free usage limits section is checked again.
- Gemini's free-tier numbers are per project and shown in AI Studio; do not hard-code a rate limit for them.
- Brave and Cerebras remain excluded (no free plan / trial credit). Nothing here adds a billing account or a paid model.
