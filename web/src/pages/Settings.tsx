import { useEffect, useState } from "react";
import type { ProviderView, Session } from "../lib/api";
import { addProvider, getHealth, getProviders, getRegistry, logout, removeProvider, ApiError } from "../lib/api";
import { providerConfigSchema } from "../lib/schemas";

const PROVIDERS = [
  { id: "groq", name: "Groq", hint: "Free tier models: gpt-oss, qwen" },
  { id: "openrouter", name: "OpenRouter", hint: "Free router, 50 requests/day by default" },
  { id: "gemini", name: "Google AI Studio", hint: "Unpaid tier may use your content to improve Google products" },
];

export default function Settings({ session, onProvidersChanged, onLogout, preview }: {
  session: Session; onProvidersChanged: () => void; onLogout: () => void; preview: boolean;
}) {
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [registry, setRegistry] = useState<{ models: unknown[]; dateChecked: string } | null>(null);
  const [health, setHealth] = useState<{ status: string; zeroCostMode: boolean; compute: Record<string, string>; infrastructureSpend: string } | null>(null);
  const [provider, setProvider] = useState("groq");
  const [key, setKey] = useState("");
  const [persist, setPersist] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [p, r, h] = await Promise.all([getProviders(), getRegistry(), getHealth()]);
      setProviders(p.providers);
      setRegistry(r);
      setHealth({ status: h.status, zeroCostMode: h.zeroCostMode, compute: h.compute, infrastructureSpend: p.costDisplay.infrastructureSpend });
    } catch { /* keep the last known state */ }
  }
  useEffect(() => { refresh(); }, []);

  async function save() {
    const parsed = providerConfigSchema.safeParse({ provider, apiKey: key, persist });
    if (!parsed.success) { setError("Enter a valid API key (8–512 characters)."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await addProvider(provider, key, persist && session.role === "owner");
      setKey(""); setNotice(`Credential: Your API key is ${persist && session.role === "owner" ? "saved for this account" : "kept for this session only"}.`);
      await refresh(); onProvidersChanged();
    } catch (e) { setError(e instanceof ApiError ? e.message : "Could not save the credential."); }
    finally { setBusy(false); }
  }
  async function remove(id: string) {
    setError("");
    try { await removeProvider(id); await refresh(); onProvidersChanged(); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not remove the credential."); }
  }

  return <div className="page">
    <div className="page-head"><div><h1 style={{ margin: 0 }}>Settings</h1><span className="eyebrow">Your providers, your keys, your privacy.</span></div>
      <button onClick={async () => { await logout().catch(() => {}); onLogout(); }}>Log out</button></div>
    {preview && <div className="notice" style={{ marginBottom: 14 }}>Design preview: provider and health data are local mocks. Do not enter a real key here.</div>}
    {!providers.some((p) => p.enabled) && <div className="notice" style={{ marginBottom: 14 }}><b>Configure your AI provider to begin.</b><p className="muted" style={{ margin: 0 }}>Orqis Relay does not share a provider key between users.</p></div>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="pill good" role="status">{notice}</p>}
    <div className="grid" style={{ alignItems: "start" }}>
      <div className="card stack">
        <h2>AI providers</h2>
        <div className="task-list">{providers.map((p) => <div className="task-row" key={p.provider}>
          <span className="grow"><b>{PROVIDERS.find((x) => x.id === p.provider)?.name ?? p.provider}</b><br />
            <small>{p.enabled ? `${p.credentialLabel} · ${p.scope === "persistent" ? "saved encrypted" : "session only"}` : "Not configured"}</small></span>
          {p.enabled && <button className="danger" onClick={() => remove(p.provider)}>Remove key</button>}
        </div>)}</div>
        <hr className="divider" />
        <h3>Add provider</h3>
        <div><label htmlFor="provider">Provider</label><select id="provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <small>{PROVIDERS.find((p) => p.id === provider)?.hint}</small></div>
        <div><label htmlFor="apiKey">Your API key</label><input id="apiKey" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste your own key" /></div>
        {session.role === "owner" && <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} /><span>Keep this key after the session (needs an encryption secret)</span></label>}
        <button className="primary" onClick={save} disabled={busy || !key}>Add provider</button>
        <p className="eyebrow">Keys are sent once to the Worker over same-origin HTTPS and never stored in the browser, URLs, logs or events. Session-only is the default.</p>
      </div>
      <div className="stack">
        <div className="card"><h2>Cost</h2>
          <div className="kpi">{health?.infrastructureSpend ?? "$0.00"}</div>
          <p className="muted">Orqis infrastructure spend (Cloudflare Free). Reported, not estimated.</p>
          <div className="row"><span className="pill good">Never use paid models</span><span className="pill">{health?.zeroCostMode ?? session.zeroCostMode ? "Zero-cost mode on" : "Zero-cost mode off"}</span></div>
          <p className="eyebrow" style={{ marginTop: 10 }}>Your own provider's usage and any provider-side charges are separate from Orqis infrastructure. Free-tier limits shown in the registry were checked {registry?.dateChecked ?? "2027-01-01"}.</p>
        </div>
        <div className="card"><h2>Compute and health</h2>
          <p className="muted">Worker status: {health?.status ?? "unknown"}</p>
          <table><tbody>{Object.entries(health?.compute ?? {}).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table>
          <p className="eyebrow">Oracle compute is disabled by default: its free tier needs a card and a trial, which this project does not use.</p>
        </div>
        <div className="card"><h2>Privacy</h2>
          <p><b>Private</b> in Chat and Battle excludes models whose unpaid tier uses prompts to improve the provider's products.</p>
          <p className="eyebrow">Signed HttpOnly same-site session · user-scoped credentials · no shared AI quota.</p>
        </div>
      </div>
    </div>
  </div>;
}
