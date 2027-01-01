// Shared fake provider for tests. Nothing here contacts a real API or uses a real key.
export function fakeProvider(options = {}) {
  const seen = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    const last = body.messages.at(-1).content;
    seen.push({ url, body, last, init });
    if (body.model === options.down) return new Response("", { status: 500 });
    if (options.status && seen.length <= (options.statusTimes ?? 1)) {
      return new Response("", { status: options.status, headers: options.headers ?? {} });
    }
    const kind = last.startsWith("Other models") ? "challenge" : last.startsWith("Question:") ? "judge" : "open";
    const content = options.content
      ? options.content({ body, last, kind })
      : kind === "open" ? `ANSWER-${body.model}` : "flaw found FINAL: better";
    return Response.json({ choices: [{ message: { content } }] });
  };
  return { fetch: fn, seen };
}

export async function withFetch(provider, fn) {
  const before = globalThis.fetch;
  globalThis.fetch = provider.fetch ?? provider;
  try {
    return await fn();
  } finally {
    globalThis.fetch = before;
  }
}
