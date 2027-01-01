/** Safe markdown: no raw HTML, no remote images, no private chain-of-thought. */

export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<think>[\s\S]*$/gi, "");
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Inline formatting on already-escaped text. Links are text + href only. */
function inline(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, (_m, c) => `<code>${c}</code>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, (_m, c) => `<strong>${c}</strong>`);
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, (_m, pre, c) => `${pre}<em>${c}</em>`);
  // Only http(s) links; never emit <img>, <iframe>, <script> or inline handlers.
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_m, label, href) => `<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`);
  return out;
}

/** Returns HTML built only from escaped text and a fixed set of tags. */
export function renderMarkdown(raw: string): string {
  const text = stripThinking(raw ?? "");
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inCode = false, inList = false;
  const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
  for (const line of lines) {
    if (line.trim().startsWith("```")) { closeList(); out.push(inCode ? "</code></pre>" : "<pre><code>"); inCode = !inCode; continue; }
    if (inCode) { out.push(escapeHtml(line) + "\n"); continue; }
    if (/^\s*[-*] /.test(line)) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline(line.replace(/^\s*[-*] /, ""))}</li>`); continue; }
    closeList();
    if (/^#{1,3} /.test(line)) { const n = line.match(/^#+/)![0].length; out.push(`<h${n + 2}>${inline(line.slice(n + 1))}</h${n + 2}>`); continue; }
    if (!line.trim()) { out.push(""); continue; }
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode) out.push("</code></pre>");
  return out.join("\n");
}
