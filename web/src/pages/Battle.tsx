import { useState } from "react";
import type { ChatMessage, ModelView } from "../lib/api";
import { api, ApiError, saveChat } from "../lib/api";
import { chatRequestSchema } from "../lib/schemas";
import Markdown from "../components/Markdown";
import ModelPicker from "../components/ModelPicker";

type BattleResult = { answer: string; battled: boolean; calls: number; judge?: string; failed: string[];
  log: { round: string; model: string; text: string }[] };

export default function Battle({ models, privateMode, onPrivateMode, preview }: {
  models: ModelView[]; privateMode: boolean; onPrivateMode: (v: boolean) => void; preview: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BattleResult | null>(null);
  const [error, setError] = useState("");
  const [showArgument, setShowArgument] = useState(false);
  const usable = privateMode ? models.filter((m) => !m.trainsOnData) : models;
  const chosen = usable.filter((m) => selected.includes(m.id));
  const disabledReason = chosen.length < 2 ? "Battle needs two or more models. Configure another AI provider, or turn off Private." : "";

  async function run() {
    const text = question.trim();
    if (!text || busy || disabledReason) return;
    const messages: ChatMessage[] = [{ role: "user", content: text }];
    const body = { messages, ids: chosen.map((m) => m.id), mode: "battle" };
    if (!chatRequestSchema.safeParse(body).success) { setError("Check the question and models."); return; }
    setBusy(true); setResult(null); setError("");
    try {
      const out = await api<BattleResult>("/api/chat", { method: "POST", body: JSON.stringify(body) });
      setResult(out);
      await saveChat(`Battle: ${text.slice(0, 50)}`, [...messages, { role: "assistant", content: out.answer }]).catch(() => {});
    } catch (e) { setError(e instanceof ApiError ? e.message : "Battle could not complete."); }
    finally { setBusy(false); }
  }

  return <div className="page">
    <div className="page-head"><div><h1 style={{ margin: 0 }}>Battle</h1><span className="eyebrow">Independent answers, challenges, revisions, then an anonymous judge.</span></div>
      <span className="pill">No web search</span></div>
    <div className="notice" style={{ marginBottom: 16 }}>Battle does not search the web. Models answer from what they know, so verify any factual claim yourself. With 3+ models the last one only judges.</div>
    {preview && <div className="notice" style={{ marginBottom: 16 }}>Design preview: this page uses local mock API data, so a battle here would not call any provider.</div>}
    <div className="card stack">
      <div><label htmlFor="battle-q">Question</label>
        <textarea id="battle-q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask something worth arguing about…" /></div>
      <div className="row">
        <ModelPicker models={models} selected={selected} privateMode={privateMode} onChange={setSelected} />
        <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={privateMode} onChange={(e) => onPrivateMode(e.target.checked)} /><span className="eyebrow">Private</span></label>
        <span className="grow" />
        <button className="primary" onClick={run} disabled={busy || !!disabledReason || !question.trim()}>{busy ? "Running battle…" : "Run battle"}</button>
      </div>
      {disabledReason && <p className="muted" role="status">{disabledReason}</p>}
      {!disabledReason && <p className="eyebrow">Uses about {chosen.length > 2 ? 2 * chosen.length - 1 : 5} model calls instead of 1. Each uses your own key's free quota.</p>}
    </div>
    {error && <p className="error" role="alert" style={{ marginTop: 16 }}>{error}</p>}
    {busy && <p role="status" style={{ marginTop: 16 }}>Models are arguing. This can take a minute.</p>}
    {result && <div className="stack" style={{ marginTop: 18 }}>
      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <span className={`pill ${result.battled ? "good" : "warn"}`}>{result.battled ? "Battle ran" : "Battle did not complete"}</span>
          <span className="pill">{result.calls} model calls</span>
          {result.judge && <span className="pill">Judge: {result.judge}</span>}
          <span className="grow" />
          <button onClick={() => setShowArgument(!showArgument)} aria-expanded={showArgument}>Show the argument</button>
        </div>
        <Markdown text={result.answer} />
        {!!result.failed.length && <div><h3>Failed calls</h3><ul>{result.failed.map((f, i) => <li key={i}>{f}</li>)}</ul></div>}
      </div>
      {showArgument && <div className="card"><h2>The argument</h2>
        {!result.log.length && <p className="muted">No argument was recorded; the battle stopped early.</p>}
        {result.log.map((x, i) => <div key={i} style={{ marginBottom: 16 }}><p className="eyebrow">{x.model} · {x.round}</p><Markdown text={x.text} /></div>)}
      </div>}
    </div>}
  </div>;
}
