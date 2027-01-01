# Security model

## Secrets

- Provider keys live only in Cloudflare Worker secrets (owner) or in the server-side credential vault (BYOK). They are never in code, HTML, frontend JS, client env vars, cookies, localStorage, logs, events, agent prompts, skills, error messages or GitHub files.
- `.env`, `.dev.vars`, `*.pem`, `*.key`, OCI config and credential JSON are ignored by `.gitignore`; `.env.example` has variable names only.
- `publicError()` never returns a raw stack trace or raw provider error body. `redact()` strips `sk-`, `gsk_`, `AIza`, `Bearer` and `api_key/authorization/...` patterns from events and errors.
- No credential was found in the existing Git history (only README and the prompt baseline were present). If a key is ever exposed, rotate it in the provider console and update the Worker secret — deleting a file does not remove it from history.

## BYOK isolation

- `resolveCredentials()` returns only the current principal's map. For guests, Worker secrets are unreachable; for the owner, their own BYOK entries take precedence over their own Worker secrets.
- `assertOwnership()`, `createMemoryRunStore`, `createMemoryChatStore`, `createMemoryFileStore` and `vault.assertIsolation` enforce `user_id` server-side; obscure ids are not authorisation.
- Each agent in a run inherits that run's user-scoped credentials. `assertNoSecretsInContext()` blocks any key from entering agent or synthesis context. Skills receive name/description only and can never grant a tool, secret, shell, network or filesystem permission.
- Session-only credentials are the default and live in isolate memory with a TTL. Persistent credentials are AES-GCM ciphertext (Web Crypto, random 12-byte IV) under `CREDENTIAL_ENCRYPTION_KEY`; there is no plaintext persistence and no invented cryptography.

## Authentication, sessions, CSRF

- `APP_PASSWORD` (owner) and optional `GUEST_PASSWORD` (friend) are compared in constant time. Login is rate limited (5/min per IP) and returns a signed HMAC-SHA256, `HttpOnly; Secure; SameSite=Strict` cookie with a 12-hour expiry.
- Cookie-authenticated writes require same-origin (`Origin` host must match). The legacy `x-app-password` header path remains for the existing page.
- Guest sessions get a random session-scoped identity; persistent storage is owner-only.

## Network and tools

- `assertSafeUrl()` allows only http(s) on ports 80/443, blocks credentials in URLs, localhost, `.local`/`.internal`, IPv4 private/link-local/CGNAT ranges, IPv6 private/loopback/mapped ranges and cloud metadata hosts.
- `assertAllowedOrigin()` limits fetching to URLs from the user's prompt, search results or same-site hosts. `fetchChecked()` uses `redirect: "manual"`, revalidates every redirect, and caps response size and time.
- Uploaded filenames with path traversal are rejected. Large artifacts are referenced by id, never copied through Worker memory or D1 rows.
- The React app calls only same-origin `/api/*`. `web/src/lib/markdown.ts` escapes every source character and emits a fixed tag set (no raw HTML, `<img>`, `<iframe>` or inline handlers); only http(s) links become anchors and they get `noopener noreferrer nofollow`. Remote images are never loaded by the renderer.

## Compute isolation

- Compute jobs carry explicit permissions: `network`, `filesystem`, `secrets: false`. `oracleComputeProvider.submitJob()` rejects any job asking for secrets and signs requests (HMAC + timestamp + job id) for replay protection.
- The Oracle adapter is disabled by default; no unauthenticated `/run-python` endpoint exists. Arbitrary untrusted code execution is **not** claimed to be sandboxed in this version — script execution from skills is not implemented.

## Failure handling

Errors are classified (`retryable`, `non-retryable`, `requires-user-action`, `quota-exhausted`); retries are bounded by `maxRetries` and step ids; billing errors (402) stop immediately; quota exhaustion queues; cancellation propagates to tasks and compute jobs where supported.

## Known limitations (do not claim otherwise)

- Login limiting, run state and session-only credential memory are **per Worker isolate**. A Durable Object-backed `GovernorDO`/`RunDO` is a later phase; isolates can evict state, so a friend may need to re-enter a session key.
- D1 bindings/migrations are not wired against a real database; the memory repositories are the active path.
- The React UI exists but has **not** been exercised in iPad Safari against a live Worker; no UI-level CSRF token or content-security policy has been tested in a browser. Same-origin checks on writes and the signed cookie are exercised in unit/API tests.
- The streaming endpoint (`/api/chat/stream`) uses the same registry allowlist, user-scoped key and `max_price: 0` guard as the non-streaming egress, and strips `<think>` blocks before they reach the client.
- No real provider, Cloudflare deploy or Oracle VM has been tested from this workspace.
