import { useEffect, useRef, useState } from "react";
import type { ChatMessage, ChatRecord, ModelView } from "../lib/api";
import { deleteChat, listChats, saveChat, streamChat, ApiError } from "../lib/api";
import { chatRequestSchema } from "../lib/schemas";
import { formatTokens, prepareAttachment, tooBigForModel, type Attachment } from "../lib/files";
import Markdown from "../components/Markdown";
import ModelPicker from "../components/ModelPicker";

const ACCEPT = ".txt,.md,.csv,.json,.log,.pdf,.docx,.png,.jpg,.jpeg,.webp,.gif";

export default function Chat({ models, chats, setChats, privateMode, onPrivateMode , preview }: {
  models: ModelView[]; chats: ChatRecord[]; setChats: (c: ChatRecord[]) => void;
  privateMode: boolean; onPrivateMode: (v: boolean) => void; preview: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [effort, setEffort] = useState("medium");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatId, setChatId] = useState<string | undefined>();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const thread = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight }); }, [messages, streamText]);
  useEffect(() => { setSelected((ids) => ids.filter((id) => models.some((m) => m.id === id && (!privateMode || !m.trainsOnData)))); }, [models, privateMode]);
  const model = models.find((m) => m.id === selected[0]);
  const contextTokens = attachments.reduce((n, a) => n + a.tokens, 0);

  async function refreshChats() { try { setChats((await listChats()).chats); } catch { /* keep the current list */ } }
  async function openChat(id: string) {
    const c = chats.find((x) => x.id === id);
    if (!c) return;
    setChatId(c.id); setMessages(c.messages); setError(""); setShowHistory(false);
  }
  function newChat() { setChatId(undefined); setMessages([]); setAttachments([]); setError(""); setStreamText(""); }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const errs: string[] = []; const next: Attachment[] = [];
    for (const f of Array.from(files)) {
      const out = await prepareAttachment(f, { vision: !!model?.vision, context: model?.context ?? 0 });
      if (out.attachment) next.push(out.attachment);
      if (out.error) errs.push(out.error);
    }
    setAttachments((a) => [...a, ...next].slice(0, 8));
    setFileErrors(errs);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    setError(""); setFileErrors([]);
    const userMessage: ChatMessage = { role: "user", content: text, model: model?.name,
      ...(attachments.length ? { attachments: attachments.map(({ name, tokens }) => ({ name, tokens })) } : {}) };
    // Attachments are attached to this turn only; no key or chain-of-thought ever enters messages.
    const providerMessages = [...messages.slice(-12), userMessage].map((m, i, all) =>
      i === all.length - 1 && attachments.length
        ? { ...m, attachments: attachments.map(({ name, text: fileText, dataUrl }) => ({ name, ...(fileText ? { text: fileText } : {}), ...(dataUrl ? { dataUrl } : {}) })) }
        : { role: m.role, content: m.content });
    const body = { messages: providerMessages, ids: [model?.id ?? ""], mode: "chat", ...(model?.effort ? { effort } : {}) };
    const parsed = chatRequestSchema.safeParse(body);
    if (!parsed.success) { setError("Check the message and model before sending."); return; }
    if (!model) { setError(models.length ? "Choose a model first." : "Configure your AI provider to begin."); return; }
    if (tooBigForModel(contextTokens, model.context)) { setError("These files may exceed the model's context window. Remove a file and try again."); return; }
    setMessages((prev) => [...prev, userMessage]); setDraft(""); setAttachments([]);
    setBusy(true); setStreamText("");
    const controller = new AbortController(); abort.current = controller;
    let answer = "";
    try {
      await streamChat(body, (delta) => { answer += delta; setStreamText(answer); }, controller.signal);
      const next = [...messages.slice(-12), userMessage, { role: "assistant" as const, content: answer || "The model returned no text.", model: model.name }];
      setMessages(next);
      const title = text.slice(0, 60);
      const saved = await saveChat(title, next, chatId);
      setChatId(saved.id);
      await refreshChats();
    } catch (e) {
      if (controller.signal.aborted && answer) {
        setMessages((prev) => [...prev, { role: "assistant", content: answer + "\n\n(Stopped)", model: model.name }]);
      } else setError(e instanceof ApiError ? e.message : "Could not complete the reply.");
    } finally { setBusy(false); setStreamText(""); abort.current = null; }
  }

  return <div className="chat-page">
    <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
      <div><h1 style={{ margin: 0 }}>Chat</h1><span className="eyebrow">One model, your key, streaming replies.</span></div>
      <div className="row"><button onClick={() => setShowHistory(!showHistory)} aria-expanded={showHistory}>Saved history ({chats.length})</button><button onClick={newChat}>New chat</button></div>
    </div>
    {preview && <div className="notice" style={{ marginBottom: 12 }}>Design preview: replies here come from a local mock stream. No provider is called and nothing is saved to a server.</div>}
    {showHistory && <div className="card" style={{ marginBottom: 12 }}>
      <h3>Saved chats</h3>
      {!chats.length && <p className="muted">No saved chats yet. Send a message and it will be saved here.</p>}
      <div className="task-list">{chats.map((c) => <div className="task-row" key={c.id}>
        <button className="grow" style={{ justifyContent: "flex-start", border: 0, background: "transparent" }} onClick={() => openChat(c.id)}>{c.title || "Untitled chat"}</button>
        <small>{new Date(c.updatedAt).toLocaleDateString()}</small>
        <button className="danger icon" aria-label={`Delete ${c.title}`} onClick={async () => { await deleteChat(c.id); if (chatId === c.id) newChat(); await refreshChats(); }}>Remove</button>
      </div>)}</div>
    </div>}
    <div className="thread" ref={thread} aria-live="polite">
      {!messages.length && !streamText && <div className="empty"><h2>{models.length ? "Start with a question" : "Configure your AI provider to begin"}</h2><p>{models.length ? "Saved history, files and images work on models that support them." : "Add your own key in Settings → AI providers. No shared key is used."}</p></div>}
      {messages.map((m, i) => <div className={`bubble ${m.role}`} key={i}>
        <div className="meta"><span>{m.role === "user" ? "You" : m.model ?? "Assistant"}</span>
          {m.attachments?.map((a, j) => <span className="pill" key={j}>{a.name} · {formatTokens(a.tokens)}</span>)}
        </div>
        {m.role === "assistant" ? <Markdown text={m.content} /> : <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div>}
      </div>)}
      {(busy || streamText) && <div className="bubble"><div className="meta">{model?.name ?? "Assistant"} · streaming</div>
        {streamText ? <Markdown text={streamText} /> : <p className="muted">Waiting for the first token…</p>}</div>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="composer">
      {!!attachments.length && <div className="attach-list">{attachments.map((a, i) => <span className="attach" key={i}>{a.kind === "image" ? "Image" : "File"}: {a.name} · {formatTokens(a.tokens)}
        <button aria-label={`Remove ${a.name}`} onClick={() => setAttachments((l) => l.filter((_, j) => j !== i))}>✕</button></span>)}</div>}
      {!!fileErrors.length && <div className="error" role="alert">{fileErrors.join(" ")}</div>}
      {!!contextTokens && <p className="eyebrow">Attachments: {formatTokens(contextTokens)} estimated. {model?.context ? tooBigForModel(contextTokens, model.context) ? "May exceed the context window." : "Within the model's context window." : "Context size for this model is not published."}</p>}
      <textarea aria-label="Message" placeholder="Ask the model anything…" value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }} />
      <div className="controls">
        <ModelPicker models={models} selected={selected} privateMode={privateMode} onChange={(ids) => setSelected(ids.slice(-1))} />
        <button type="button" onClick={() => fileInput.current?.click()}>Attach file</button>
        <input className="hidden" ref={fileInput} type="file" multiple accept={ACCEPT} aria-label="Attach files" onChange={(e) => onFiles(e.target.files)} />
        {model?.effort && <label className="row" style={{ margin: 0, gap: 6 }}><span className="eyebrow">Effort</span>
          <select aria-label="Reasoning effort" value={effort} onChange={(e) => setEffort(e.target.value)} style={{ width: 110 }}>
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
          </select></label>}
        <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={privateMode} onChange={(e) => onPrivateMode(e.target.checked)} /><span className="eyebrow">Private</span></label>
        <span className="grow" />
        {busy ? <button onClick={() => abort.current?.abort()}>Stop reply</button> : <button className="primary" onClick={send} disabled={!draft.trim()}>Send message</button>}
      </div>
      <p className="eyebrow" style={{ margin: "8px 0 0" }}>Private hides models that learn from prompts. Files are read on this device; only this turn's text or image goes to your chosen model.</p>
    </div>
  </div>;
}
