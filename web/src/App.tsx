import { useCallback, useEffect, useState } from "react";
import type { ChatRecord, ModelView, Session } from "./lib/api";
import { getModels, getRegistry, getSession, listChats, login, ApiError } from "./lib/api";
import Chat from "./pages/Chat";
import Battle from "./pages/Battle";
import Runs from "./pages/Runs";
import Settings from "./pages/Settings";

type Page = "chat" | "battle" | "runs" | "settings";
const PAGES: { id: Page; label: string; icon: string }[] = [
  { id: "chat", label: "Chat", icon: "○" },
  { id: "battle", label: "Battle", icon: "⇄" },
  { id: "runs", label: "Runs", icon: "▦" },
  { id: "settings", label: "Settings", icon: "⚙" },
];

/** @param {string} hash */
const pageFromHash = (hash: string): Page => {
  const p = hash.replace(/^#\/?/, "");
  return PAGES.some((x) => x.id === p) ? p as Page : "chat";
};

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [page, setPage] = useState<Page>(pageFromHash(location.hash));
  const [models, setModels] = useState<ModelView[]>([]);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [privateMode, setPrivateMode] = useState(true);

  const loadData = useCallback(async () => {
    try {
      const [registry, baseline, chatList] = await Promise.all([
        getRegistry().catch(() => null), getModels().catch(() => [] as ModelView[]), listChats().catch(() => ({ chats: [] as ChatRecord[] })),
      ]);
      const full: ModelView[] = registry?.models ?? [];
      const merged: ModelView[] = full.length ? full : baseline.map((m) => ({ ...m, provider: "", vision: false, trainsOnData: false, context: 0, limits: null, dateChecked: "" }));
      setModels(merged); setChats(chatList.chats);
    } catch { /* the page still renders with empty data */ }
  }, []);

  useEffect(() => {
    getSession().then((s) => setSession(s)).catch(() => setSession(null)).finally(() => setChecking(false));
    const onHash = () => setPage(pageFromHash(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => { if (session) loadData(); }, [session, loadData]);
  const navigate = (p: Page) => { location.hash = `/${p}`; setPage(p); };

  if (checking) return <div className="empty" style={{ margin: 40 }}>Connecting to Orqis Relay…</div>;
  if (!session) return <div className="page" style={{ maxWidth: 400, marginTop: 60 }}>
    <div className="brand"><span className="brand-mark">OR</span><h1>Orqis Relay</h1></div>
    <div className="card stack">
      <div><h2>Sign in</h2><p className="muted">One app password, set as a Cloudflare Worker secret. Your provider keys are added later in Settings.</p></div>
      <div><label htmlFor="pw">App password</label><input id="pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") doLogin(); }} /></div>
      {loginError && <p className="error" role="alert">{loginError}</p>}
      <button className="primary" onClick={doLogin}>Sign in</button>
    </div>
  </div>;

  return <div className="app">
    <nav className="sidebar" aria-label="Main">
      <div className="brand"><span className="brand-mark">OR</span><span><h2 style={{ margin: 0 }}>Orqis Relay</h2><span className="eyebrow">Zero-cost orchestration</span></span></div>
      {PAGES.map((p) => <button key={p.id} className={`nav-item ${page === p.id ? "active" : ""}`} aria-current={page === p.id ? "page" : undefined} onClick={() => navigate(p.id)}>
        <span aria-hidden="true">{p.icon}</span>{p.label}</button>)}
      <div className="sidebar-bottom"><span className="pill good">$0.00 infrastructure</span>
        <p className="eyebrow" style={{ marginTop: 8 }}>{session.role === "owner" ? "Owner" : "Guest"} · {session.userId}</p></div>
    </nav>
    <div className="main">
      <header className="topbar"><h2 style={{ margin: 0 }}>{PAGES.find((p) => p.id === page)?.label}</h2>
        <span className="grow" />
        <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={privateMode} onChange={(e) => setPrivateMode(e.target.checked)} /><span className="eyebrow">Private</span></label>
        <span className="pill">{models.length} models</span>
      </header>
      <main className="content">
        {page === "chat" && <Chat models={models} chats={chats} setChats={setChats} privateMode={privateMode} onPrivateMode={setPrivateMode} preview={!!session.preview} />}
        {page === "battle" && <Battle models={models} privateMode={privateMode} onPrivateMode={setPrivateMode} preview={!!session.preview} />}
        {page === "runs" && <Runs preview={!!session.preview} />}
        {page === "settings" && <Settings session={session} onProvidersChanged={loadData} onLogout={() => setSession(null)} preview={!!session.preview} />}
      </main>
    </div>
  </div>;

  async function doLogin() {
    setLoginError("");
    try { await login(password); setSession(await getSession()); setPassword(""); }
    catch (e) { setLoginError(e instanceof ApiError ? e.message : "Could not sign in."); }
  }
}
