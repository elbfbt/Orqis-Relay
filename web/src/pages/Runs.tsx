import { useEffect, useState } from "react";
import type { OrqisEvent, RunRecord } from "../lib/api";
import { cancelRun, getEvents, getRun, listRuns, startRun, ApiError } from "../lib/api";
import { runRequestSchema } from "../lib/schemas";
import Markdown from "../components/Markdown";

type TaskView = { id: string; role: string; goal: string; state: string; attempts: number; needs?: string[]; skills?: string[]; score?: number };

const stateClass = (s: string) =>
  ["PASSED", "COMPLETED", "DONE"].includes(s) ? "done" : ["FAILED", "UNRESOLVED", "CANCELLED", "BLOCKED"].includes(s) ? "fail" : "wait";

function defaultPlan(count: number): { id: string; role: string; goal: string; needs: string[]; skills: string[]; tools: string[]; require: string[]; maxRetries: number; state: string; attempts: number }[] {
  const roles = ["researcher", "researcher", "critical reviewer", "report writer"];
  return Array.from({ length: count }, (_, i) => ({
    id: `task-${i + 1}`, role: roles[i], goal: "", needs: [], skills: i === 2 ? ["critical-review"] : [], tools: [], require: [], maxRetries: 1, state: "PENDING", attempts: 0,
  }));
}

export default function Runs({ preview, focusRun, onFocusHandled }: { preview: boolean; focusRun?: string; onFocusHandled?: () => void }) {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [active, setActive] = useState<RunRecord | null>(null);
  const [events, setEvents] = useState<OrqisEvent[]>([]);
  const [objective, setObjective] = useState("");
  const [mode, setMode] = useState<"auto" | "manual" | "hybrid">("auto");
  const [plan, setPlan] = useState(defaultPlan(3));
  const [review, setReview] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showWork, setShowWork] = useState(true);

  async function refresh() { try { setRuns((await listRuns()).runs); } catch { /* keep list */ } }
  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    if (!focusRun) return;
    open(focusRun);
    onFocusHandled?.();
  }, [focusRun]);
  async function open(id: string) {
    try { const r = await getRun(id); setActive(r); setEvents(r.events ?? []); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not open the run."); }
  }
  useEffect(() => {
    if (!active || !busy) return;
    const timer = setInterval(async () => {
      try {
        const afterSeq = events.at(-1)?.seq ?? 0;
        const { events: more } = await getEvents(active.id, afterSeq);
        if (more.length) setEvents((prev) => [...prev, ...more]);
      } catch { /* next tick retries */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [active?.id, busy, events.length]);

  async function submit() {
    const filled = plan.map((t) => ({ ...t, goal: t.goal.trim() || objective.trim() }));
    const body = { objective: objective.trim(), mode, plan: filled };
    if (!runRequestSchema.safeParse(body).success) { setError("Add an objective and at least one task goal (max 8 tasks)."); return; }
    setBusy(true); setError(""); setActive(null); setEvents([]);
    try {
      const out = await startRun(body.objective, body.mode, body.plan);
      await refresh(); await open(out.runId);
      if (out.events.length) setEvents(out.events);
    } catch (e) { setError(e instanceof ApiError ? e.message : "Run could not start."); }
    finally { setBusy(false); }
  }
  async function stop() {
    if (!active) return;
    try { await cancelRun(active.id); await open(active.id); await refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not stop the run."); }
  }
  const tasks = (active?.tasks ?? []) as TaskView[];
  const done = tasks.filter((t) => ["PASSED", "COMPLETED"].includes(t.state)).length;

  return <div className="page">
    <div className="page-head"><div><h1 style={{ margin: 0 }}>Runs</h1><span className="eyebrow">Code is the manager. Tasks, states, retries and events come from the engine.</span></div>
      <span className="pill">{runs.length} saved runs</span></div>
    {preview && <div className="notice" style={{ marginBottom: 14 }}>Design preview: run lists here are local mock data. Starting a run would not call a real provider.</div>}
    <div className="notice" style={{ marginBottom: 16 }}>Search, source extraction and validation gates arrive in a later phase. Until then, a run reports "Couldn't verify" instead of inventing citations.</div>
    {busy && <div className="team-line" style={{ marginBottom: 16 }} role="status"><span className="dot" /><b>Team is working…</b>
      <button onClick={() => setShowWork(!showWork)}>{showWork ? "Hide work" : "Show work"}</button><button onClick={stop}>Stop</button></div>}
    {active && !busy && <div className="team-line" style={{ marginBottom: 16 }} role="status"><span className="dot" /><b>{active.status === "RUNNING" ? "Team is working" : "Team finished"}, {done} of {tasks.length} tasks done</b>
      <button onClick={() => setShowWork(!showWork)}>{showWork ? "Hide work" : "Show work"}</button><button onClick={stop}>Stop</button></div>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="grid" style={{ gridTemplateColumns: "minmax(280px, 360px) minmax(0, 1fr)", alignItems: "start" }}>
      <div className="stack">
        <div className="card stack">
          <h2>Start a run</h2>
          <div><label htmlFor="objective">Objective</label><textarea id="objective" value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="Compare dental master's programs…" /></div>
          <div><label htmlFor="mode">Mode</label><select id="mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="auto">Auto</option><option value="manual">Manual</option><option value="hybrid">Hybrid</option></select>
            <small>Hybrid keeps the tasks you edit unchanged.</small></div>
          <div><label htmlFor="tasks">Tasks (max 8)</label>
            <select id="tasks" value={plan.length} onChange={(e) => setPlan(defaultPlan(Number(e.target.value)))}>
              {[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} tasks</option>)}</select></div>
          <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /><span>Review the plan first</span></label>
          {review && <div className="stack"><h3>Plan</h3>{plan.map((t, i) => <div key={t.id}><label htmlFor={`goal-${i}`}>{t.id} · {t.role}</label>
            <input id={`goal-${i}`} value={t.goal} placeholder={objective || "Task goal"} onChange={(e) => setPlan((p) => p.map((x, j) => j === i ? { ...x, goal: e.target.value } : x))} /></div>)}</div>}
          <button className="primary" onClick={submit} disabled={busy}>{busy ? "Running…" : "Start run"}</button>
        </div>
        <div className="card"><h2>Run history</h2>
          {!runs.length && <p className="muted">No runs yet.</p>}
          <div className="task-list">{runs.map((r) => <button key={r.id} className="task-row grow" style={{ textAlign: "left" }} onClick={() => open(r.id)}>
            <span className="grow">{r.objective || r.id}</span><span className={`state ${stateClass(r.status)}`}>{r.status}</span></button>)}</div>
        </div>
      </div>
      <div className="stack">
        {!active && <div className="empty"><h2>No run selected</h2><p>Pick a saved run or start a new one to see its timeline and agents.</p></div>}
        {active && <>
          <div className="card"><div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>{active.objective || "Run"}</h2><span className={`state ${stateClass(active.status)}`}>{active.status}</span></div>
            <p className="eyebrow">{active.id} · started {new Date(active.startedAt).toLocaleString()} · {events.length} events · 3 calls at a time, by code</p>
            {!!active.unresolved.length && <div><h3>Couldn't verify</h3><ul>{active.unresolved.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
            {active.finalResult && <div><h3>Final result</h3><Markdown text={active.finalResult} /></div>}
          </div>
          {showWork && <>
            <div className="card"><h2>Task graph</h2>
              <div className="task-list">{tasks.map((t) => <div className="task-row" key={t.id}>
                <span className={`state ${stateClass(t.state)}`}>{t.state}</span>
                <span className="grow"><b>{t.id}</b> · {t.role}<br /><small>{t.goal}</small>
                  <br /><small>{t.needs?.length ? `waits for ${t.needs.join(", ")}` : "no dependencies"} · {t.attempts} retries{t.score !== undefined ? ` · score ${t.score}` : ""}</small></span>
              </div>)}</div></div>
            <div className="card"><h2>Activity</h2><p className="eyebrow">Operational events only. No model chain-of-thought is shown.</p>
              <div className="timeline">{events.map((e) => <div className="timeline-item" key={e.seq}>
                <span className="seq">#{e.seq} · {new Date(e.ts).toLocaleTimeString()}</span>
                <span><b>{e.type}</b> — {e.summary}{e.taskId ? ` (${e.taskId})` : ""}</span></div>)}</div>
              {!events.length && <p className="muted">No events recorded.</p>}
            </div>
          </>}
        </>}
      </div>
    </div>
  </div>;
}
