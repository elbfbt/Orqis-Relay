import { useEffect, useRef, useState } from "react";
import type { ModelView } from "../lib/api";

const PROVIDER_LABEL: Record<string, string> = { groq: "Groq", openrouter: "OpenRouter", gemini: "Google AI Studio" };

/** Grouped picker with capability labels. Selecting a model never shows a fake capability. */
export default function ModelPicker({ models, selected, onChange, privateMode }: {
  models: ModelView[]; selected: string[]; onChange: (ids: string[]) => void; privateMode: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const usable = privateMode ? models.filter((m) => !m.trainsOnData) : models;
  const groups = [...new Set(usable.map((m) => m.provider))].map((p) => ({ p, items: usable.filter((m) => m.provider === p) }));
  const chosen = usable.filter((m) => selected.includes(m.id));
  const label = chosen.length === 0 ? "Choose a model" : chosen.length === 1 ? chosen[0].name : `${chosen.length} models`;

  return <div className="model-menu" ref={root}>
    <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>{label} ▾</button>
    {open && <div className="model-pop" role="dialog" aria-label="Choose models">
      {!groups.length && <p className="muted">No models. Configure your AI provider to begin.</p>}
      {groups.map(({ p, items }) => <div key={p}>
        <div className="model-group">{PROVIDER_LABEL[p] ?? p}</div>
        {items.map((m) => {
          const active = selected.includes(m.id);
          return <button type="button" key={m.id} className="model-option" role="checkbox" aria-checked={active}
            onClick={() => onChange(active ? selected.filter((x) => x !== m.id) : [...selected, m.id])}>
            <span aria-hidden="true">{active ? "☑" : "☐"}</span>
            <span className="grow"><b>{m.name}</b>
              <span className="caps">
                <span className="pill">{m.vision ? "Reads images" : "Text only"}</span>
                {m.effort && <span className="pill">Has effort</span>}
                {m.trainsOnData && <span className="pill warn">Learns from prompts</span>}
                {m.context > 0 && <span className="pill">{Math.round(m.context / 1024)}k context</span>}
              </span>
            </span>
          </button>;
        })}
      </div>)}
      <p className="eyebrow" style={{ padding: "10px 8px 2px" }}>Capabilities checked {models[0]?.dateChecked ?? ""}. Higher effort uses more quota.</p>
    </div>}
  </div>;
}
