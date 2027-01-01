// SSRF protection for URL fetch tools. Reject before any fetch happens.
const BLOCKED_HOSTS = new Set([
  "localhost", "localhost.localdomain", "metadata", "metadata.google.internal",
  "instance-data", "169.254.169.254", "100.100.100.200",
]);
const BLOCKED_IPV4 = [
  /^0\./, /^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^192\.0\.0\./, /^192\.0\.2\./, /^198\.18\./, /^198\.19\./,
  /^224\./, /^240\./, /^255\.255\.255\.255$/,
];

/** @param {unknown} raw @param {{ allowPorts?: number[], allowedHosts?: string[] }} [opts] */
export function assertSafeUrl(raw, opts = {}) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("URL is required");
  let url;
  try { url = new URL(raw.trim()); } catch { throw new Error("Malformed URL"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http(s) URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) throw new Error("Internal host is not allowed");
  if (BLOCKED_IPV4.some((re) => re.test(host))) throw new Error("Private or link-local address is not allowed");
  const ipv6 = host.replace(/^\[|\]$/g, "");
  if (ipv6.includes(":")) {
    if (/^(::1|::|fc|fd|fe[89ab]|ff)/i.test(ipv6)) throw new Error("Private IPv6 address is not allowed");
    if (/^::ffff:/i.test(ipv6)) throw new Error("IPv4-mapped IPv6 address is not allowed");
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!(opts.allowPorts ?? [80, 443]).includes(port)) throw new Error("Port is not allowed");
  if (opts.allowedHosts && !opts.allowedHosts.includes(host)) throw new Error("Host is outside the allowed set");
  return url.toString();
}

/** URL fetch is only allowed from the user's prompt, search results or same-site links. */
export function assertAllowedOrigin(url, { promptUrls = [], searchResults = [], sameSiteHost = "" } = {}) {
  const host = new URL(url).hostname;
  const allowed = new Set([...promptUrls, ...searchResults].map((u) => { try { return new URL(u).hostname; } catch { return ""; } }).filter(Boolean));
  allowed.add(sameSiteHost);
  if (!allowed.has(host)) throw new Error("URL did not come from your prompt, search results or a same-site link");
  return true;
}

/** Redirects must be revalidated; never follow them automatically. */
/** @param {string} url @param {{ fetchImpl?: typeof fetch, maxBytes?: number, timeoutMs?: number, maxRedirects?: number, allowedHosts?: string[] }} [opts] */
export async function fetchChecked(url, { fetchImpl = fetch, maxBytes = 1_000_000, timeoutMs = 10_000, maxRedirects = 2, allowedHosts } = {}) {
  let current = assertSafeUrl(url, allowedHosts ? { allowedHosts } : undefined);
  for (let i = 0; i <= maxRedirects; i++) {
    const res = await fetchImpl(current, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      if (!location) throw new Error("Redirect without a location");
      current = assertSafeUrl(new URL(location, current).toString(), allowedHosts ? { allowedHosts } : undefined);
      continue;
    }
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > maxBytes) throw new Error("Response too large");
    const text = await res.text();
    if (text.length > maxBytes) throw new Error("Response too large");
    return { url: current, status: res.status, text };
  }
  throw new Error("Too many redirects");
}
