/**
 * Chat with Kojy, the coder AI — the main way to work on a bot: upload code,
 * describe a new bot, ask for fixes or ideas. The AI reads and edits the
 * files, asks for missing secrets with a form right in the chat (saved
 * encrypted, never shown to the AI), tests in a fake room and restarts the bot.
 * OWNERSHIP: apps/web/src/features/projects
 */

import { Fragment, useEffect, useRef, useState } from "react";
import { ReportCard } from "./ChecksTab";
import { useNavigate } from "react-router-dom";
import clsx from "clsx";
import { useShortcut } from "../../lib/shortcuts";
import { trpc, trpcClient, type RouterOutputs } from "../../lib/trpc";
import { uploadBotZip, zipProblem } from "../../lib/uploadZip";
import { AiUsageCircle } from "./AiUsage";
import { useWsStore } from "../../state/wsStore";
import { WorkHistoryButton } from "./WorkHistory";

type Project = RouterOutputs["projects"]["get"];
type Msg = RouterOutputs["projects"]["chatList"]["messages"][number];

const SUGGESTIONS = [
  "Look at my bot, tell me what it does, and get it running.",
  "Check my bot for bugs and fix them.",
  "Give me 5 feature ideas for my bot.",
  "Build a new bot that greets people when they join and has a !dance command.",
];

/** Step 21: a screenshot or text file waiting to go with the next message. */
type Attachment = { kind: "image"; name: string; mime: "image/jpeg" | "image/png"; data: string } | { kind: "text"; name: string; data: string };
const TEXT_FILE = /\.(py|txt|log|json|md|toml|ya?ml|js|ts|cfg|ini|csv|env\.example)$/i;
const MAX_TEXT = 60_000;

/** Shrinks a screenshot to at most 1600px wide or tall (JPEG, or PNG for small ones), so it stays well under the 1 MB limit. */
async function shrinkImage(file: File | Blob): Promise<{ mime: "image/jpeg" | "image/png"; data: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const [mime, q] of [["image/png", undefined], ["image/jpeg", 0.85], ["image/jpeg", 0.6]] as const) {
    const url = canvas.toDataURL(mime, q);
    const data = url.slice(url.indexOf(",") + 1);
    if (data.length < 1_400_000) return { mime, data };
  }
  throw new Error("That image is too big, even made smaller.");
}

async function toAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith("image/")) return { kind: "image", name: file.name || "screenshot.png", ...(await shrinkImage(file)) };
  if (!TEXT_FILE.test(file.name) && !file.type.startsWith("text/")) throw new Error(`${file.name}: send a screenshot, a text file (.py, .log, .txt, .json…) or your bot's code as a .zip.`);
  const text = await file.text();
  return { kind: "text", name: file.name, data: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… (the rest of the file is left out: it's over ${MAX_TEXT.toLocaleString()} characters)` : text };
}

const STUDIO_SUGGESTIONS = [
  "How are my bots doing?",
  "Restart all my bots.",
  "How many people chatted with my bots this week?",
  "Is the server OK?",
];

/**
 * project = a Python bot's own chat (coding tools, uploads, secrets);
 * project = null = the Studio chat about all bots.
 * onPanel: Kojy asked to show a panel (console, code, analytics…).
 */
const JS_SUGGESTIONS = [
  "What do this bot's scripts do?",
  "Add a !hello command that greets the person by name.",
  "Make it wave at everyone who joins.",
  "Convert this bot to Python so it can do more.",
];

export function ChatTab({ project, jsBot, onPanel }: {
  project: Project | null; jsBot?: { id: string; name: string }; onPanel?: (panel: string) => void;
}) {
  const utils = trpc.useUtils();
  const navigate = useNavigate();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [state, setState] = useState<{ agentState: string; progress: string | null }>({ agentState: project?.agentState ?? "idle", progress: null });
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [files, setFiles] = useState<Attachment[]>([]);
  const lastId = useRef(0);
  /**
   * Bumped by "New chat": an answer to a request sent before it is dropped,
   * so a poll that was already on its way can't put the old messages back.
   */
  const generation = useRef(0);
  /** Older messages: the oldest one shown, and whether there are more before it. */
  const [older, setOlder] = useState<{ firstId: number | null; hasMore: boolean; loading: boolean }>({ firstId: null, hasMore: false, loading: false });
  /** Set while older messages are put on top, so the view doesn't jump to the bottom. */
  const keepScroll = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const onPanelRef = useRef(onPanel);
  onPanelRef.current = onPanel;
  const pid = project?.id ?? null;
  const jid = jsBot?.id ?? null;

  // New messages: fetched right away when the runner announces a change over
  // the WebSocket (chat_update), and polled as a fallback — fast while Kojy
  // works, slower when the WebSocket is up.
  const pollNow = useRef<() => void>(() => undefined);
  const wsConnected = useWsStore((st) => st.connected);
  const wsConnectedRef = useRef(wsConnected);
  wsConnectedRef.current = wsConnected;
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    let again = false;
    lastId.current = 0;
    setMessages([]);
    const poll = async () => {
      if (inFlight) { again = true; return; }
      inFlight = true;
      clearTimeout(timer);
      let next = 5000;
      const gen = generation.current;
      try {
        const afterId = lastId.current || undefined;
        const res: { agentState: string; progress: string | null; lastId: number; messages: Msg[]; hasMore: boolean; firstId: number | null; orgId: number } = pid
          ? await trpcClient.projects.chatList.query({ id: pid, afterId })
          : jid ? await trpcClient.studio.jsChatList.query({ id: jid, afterId })
          : await trpcClient.studio.chatList.query({ afterId });
        if (stopped) return;
        // Asked before "New chat": drop it and ask again (below).
        const stale = gen !== generation.current;
        if (stale) again = true;
        if (!stale && !afterId) {
          setOlder({ firstId: res.firstId, hasMore: res.hasMore, loading: false });
          const ws = useWsStore.getState();
          if (res.orgId && !ws.subscribedOrgs.has(String(res.orgId))) ws.subscribeOrg(String(res.orgId));
        }
        const fresh = stale ? [] : res.messages.filter((m) => m.id > lastId.current);
        if (fresh.length) setMessages((prev) => [...prev, ...fresh]);
        // A new "show the console" card from Kojy switches the panel (old ones don't).
        if (afterId) for (const m of fresh) if (m.kind === "ui" && m.card?.panel) onPanelRef.current?.(m.card.panel);
        if (!stale) lastId.current = Math.max(lastId.current, res.lastId);
        setState((prev) => {
          if (prev.agentState === "working" && res.agentState !== "working") { void utils.projects.invalidate(); void utils.studio.invalidate(); }
          return { agentState: res.agentState, progress: res.progress };
        });
        const live = wsConnectedRef.current;
        next = res.agentState === "working" ? (live ? 4000 : 1200) : (live ? 15_000 : 4000);
      } catch { /* try again below */ }
      finally { inFlight = false; }
      if (stopped) return;
      if (again) { again = false; void poll(); return; }
      timer = setTimeout(() => void poll(), next);
    };
    pollNow.current = () => void poll();
    void poll();
    return () => { stopped = true; clearTimeout(timer); pollNow.current = () => undefined; };
  }, [pid, jid, utils]);

  // Kojy's answer as it's written: shown until the stored message arrives (any new message clears it).
  const chatStream = useWsStore((st) => st.chatStream);
  const [liveText, setLiveText] = useState("");
  const liveAfter = useRef(0);
  useEffect(() => {
    if (!chatStream) return;
    const mine = pid ? chatStream.thread === pid : jid ? chatStream.thread === `jsbot-${jid}` : chatStream.thread.startsWith("studio-");
    if (mine) { setLiveText(chatStream.text); liveAfter.current = lastId.current; }
  }, [chatStream, pid, jid]);
  useEffect(() => {
    if (liveText && messages.length && (messages.at(-1)?.id ?? 0) > liveAfter.current) setLiveText("");
  }, [messages, liveText]);
  useEffect(() => { if (state.agentState !== "working") setLiveText(""); }, [state.agentState]);

  const chatUpdate = useWsStore((st) => st.lastChatUpdate);
  useEffect(() => {
    if (!chatUpdate) return;
    const mine = pid ? chatUpdate.thread === pid : jid ? chatUpdate.thread === `jsbot-${jid}` : chatUpdate.thread.startsWith("studio-");
    if (mine) pollNow.current();
  }, [chatUpdate, pid, jid]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // After loading older messages, stay where the reader was.
    if (keepScroll.current !== null) { el.scrollTop = el.scrollHeight - keepScroll.current; keepScroll.current = null; return; }
    el.scrollTo({ top: el.scrollHeight });
  }, [messages.length, state.progress]);

  const loadOlder = async () => {
    if (!older.firstId || older.loading) return;
    setOlder((o) => ({ ...o, loading: true }));
    const gen = generation.current;
    try {
      const beforeId = older.firstId;
      const res = pid ? await trpcClient.projects.chatList.query({ id: pid, beforeId })
        : jid ? await trpcClient.studio.jsChatList.query({ id: jid, beforeId })
        : await trpcClient.studio.chatList.query({ beforeId });
      if (gen !== generation.current) return;
      keepScroll.current = box.current ? box.current.scrollHeight - box.current.scrollTop : null;
      setMessages((prev) => [...res.messages.filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
      setOlder({ firstId: res.firstId, hasMore: res.hasMore, loading: false });
    } catch (e) {
      setError((e as Error).message);
      setOlder((o) => ({ ...o, loading: false }));
    }
  };

  const send = async (msg: string, attach: Attachment[] = files) => {
    const withFiles = jid ? [] : attach;
    if (!msg.trim() && !withFiles.length) return;
    setError(null);
    try {
      const attachments = withFiles.length ? withFiles : undefined;
      if (pid) await trpcClient.projects.chatSend.mutate({ id: pid, text: msg.trim(), ...(attachments ? { attachments } : {}) });
      else if (jid) await trpcClient.studio.jsChatSend.mutate({ id: jid, text: msg.trim() });
      else await trpcClient.studio.chatSend.mutate({ text: msg.trim(), ...(attachments ? { attachments } : {}) });
      setText("");
      if (withFiles.length) setFiles([]);
      setState((s) => ({ ...s, agentState: "working", progress: "Thinking…" }));
      pollNow.current();
    } catch (e) { setError((e as Error).message); }
  };

  /** Screenshots and text files wait under the box; a zip is the bot's code and is uploaded at once. */
  const attach = async (list: File[]) => {
    setError(null);
    for (const f of list) {
      if (/\.zip$/i.test(f.name) || f.type === "application/zip") { await upload(f); continue; }
      try {
        const a = await toAttachment(f);
        setFiles((prev) => {
          if (prev.length >= 4 || (a.kind === "image" && prev.filter((x) => x.kind === "image").length >= 3)) { setError("At most 3 images and 4 files per message."); return prev; }
          return [...prev, a];
        });
      } catch (e) { setError((e as Error).message); }
    }
  };

  const upload = async (file: File) => {
    if (!pid) { setError("Open a bot to upload its code as a .zip."); return; }
    setError(null);
    const problem = zipProblem(file);
    if (problem) { setError(problem); return; }
    setUploading(true); setUploadPct(0);
    try {
      const r = await uploadBotZip(pid, file, setUploadPct);
      void utils.projects.invalidate();
      void utils.studio.bots.invalidate();
      await send(`I uploaded my bot's code (${file.name}: ${r.written} files${r.keptData.length ? `, kept ${r.keptData.length} existing data files` : ""}${r.entrypoint ? `, entrypoint ${r.entrypoint}` : ""}). Look at it, tell me briefly what it does, find which secrets it needs, and get it running.${r.tokens.length ? ` KojyAI found ${r.tokens.length} token${r.tokens.length === 1 ? "" : "s"} written in the code (${r.tokens.slice(0, 3).map((t) => `${t.file}:${t.line}`).join(", ")}): tell me to move ${r.tokens.length === 1 ? "it" : "them"} to Secrets (the Secrets tab has a Move to Secrets button).` : ""}`);
    } catch (e) { setError((e as Error).message); }
    finally { setUploading(false); setUploadPct(null); }
  };

  const stop = () => void (pid ? trpcClient.projects.chatStop.mutate({ id: pid })
    : jid ? trpcClient.studio.jsChatStop.mutate({ id: jid }) : trpcClient.studio.chatStop.mutate());
  const working = state.agentState === "working";
  /** After "New chat": a fresh, empty chat right away, then the lists around it refreshed. */
  const cleared = () => {
    generation.current++;
    lastId.current = 0;
    setMessages([]);
    setOlder({ firstId: null, hasMore: false, loading: false });
    setError(null);
    void utils.projects.invalidate();
    void utils.studio.invalidate();
    pollNow.current();
  };
  // Step 22: the checklist shown is the newest (it ticks itself as Kojy works); actions go under the last messages.
  const latestTodo = [...messages].reverse().find((m) => m.kind === "todo")?.id;
  const lastOwner = [...messages].reverse().find((m) => m.role === "user" && m.kind === "text")?.id;
  const lastAnswer = (() => { const last = [...messages].reverse().find((m) => m.role === "assistant" && m.kind === "text"); return last && last.id > (lastOwner ?? 0) ? last.id : undefined; })();
  const retry = async () => {
    if (!pid) return;
    setError(null);
    try {
      await trpcClient.projects.chatRetry.mutate({ id: pid });
      setState((s) => ({ ...s, agentState: "working", progress: "Trying again with another AI…" }));
      pollNow.current();
    } catch (e) { setError((e as Error).message); }
  };
  /** Step 26: ideas built on what the bot already has (half-built bits from the last check first). */
  const ideas = async (id: string) => {
    const r = await utils.projects.report.fetch({ id }).catch(() => null);
    const started = r?.report?.sections.find((x) => x.id === "unfinished")?.lines.filter((l) => l.mark !== "ok").map((l) => `- ${l.text}`) ?? [];
    void send([
      "Give me 5 ideas for new features for this bot, built on what it already has (its commands, data and settings), not generic ones.",
      ...(started.length ? ["Its last check found these started but not finished; turn them into ideas first:", ...started.slice(0, 6)] : []),
      "Keep each to one line saying what it would use, then ask which one to build.",
    ].join("\n"));
  };
  /** Puts text in the message box (e.g. "Change the plan: ") and focuses it. */
  const draft = (t: string) => { setText(t); setTimeout(() => { const el = textArea.current; if (el) { el.focus(); el.setSelectionRange(t.length, t.length); } }, 0); };
  const openBot = (kind: string, id: string) => navigate(`/studio/${kind === "javascript" ? "j" : "p"}/${id}`);

  return (
    <div className="h-full flex flex-col min-h-0"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!jsBot) void attach([...e.dataTransfer.files]); }}>
      {project ? <ChatToolbar project={project} working={working} onCleared={cleared}
        onIdeas={() => void ideas(project.id)} /> : <StudioToolbar working={working} onCleared={cleared} jsBot={jsBot} />}

      {project && <BuildProgress messages={messages} working={working} />}
      <div ref={box} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3">
        {older.hasMore && (
          <div className="text-center">
            <button onClick={() => void loadOlder()} disabled={older.loading} className="text-xs text-ink-3 hover:text-ink-2 disabled:opacity-50">
              {older.loading ? "Loading…" : "↑ Load earlier messages"}
            </button>
          </div>
        )}
        {messages.length === 0 && !working && (
          <div className="max-w-xl mx-auto text-center space-y-4 pt-8">
            {project ? (
              <>
                <p className="text-ink-2">Hi! I'm Kojy, your bot's coder. Upload your bot or tell me what to build — I'll set it up, ask for any secrets it needs, test it and keep it running.</p>
                <button onClick={() => fileInput.current?.click()} className="px-4 py-2 bg-co text-white text-sm font-semibold rounded-lg">📎 Upload my bot (.zip)</button>
              </>
            ) : jsBot ? (
              <p className="text-ink-2">Hi! I'm Kojy. {jsBot.name} is a JavaScript bot — small scripts that react to the room. I can read, change and test its scripts, or turn it into a Python bot that can do much more.</p>
            ) : (
              <p className="text-ink-2">Hi! I'm Kojy. Ask me anything about all your bots — how they're doing, numbers, the server — or tell me to start, stop or restart them. To build or fix one bot, open it on the left (or make a new one).</p>
            )}
            <div className="grid gap-2 sm:grid-cols-2 text-left">
              {(project ? SUGGESTIONS : jsBot ? JS_SUGGESTIONS : STUDIO_SUGGESTIONS).map((s) => (
                <button key={s} onClick={() => void send(s)} className="text-xs text-ink-2 border border-line rounded-lg p-3 hover:border-co/40 hover:text-ink">{s}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (m.kind === "todo" && m.id !== latestTodo ? null : <Fragment key={m.id}><MessageView m={m} projectId={pid} onPanel={onPanel} onOpenBot={openBot} onDraft={draft} onResolved={(id, saved, extra) =>
          setMessages((prev) => prev.map((x) => (x.id === id && x.card ? { ...x, card: { ...x.card, ...extra, resolved: true, saved } } : x)))} />
          {!working && m.id === lastOwner && <div className="flex justify-end -mt-2"><button type="button" onClick={() => draft(m.content)} className="text-[11px] text-ink-3 hover:text-ink">✎ Edit and send again</button></div>}
          {!working && pid && m.id === lastAnswer && <AnswerActions m={m} send={(t) => void send(t, [])} retry={() => void retry()} />}
        </Fragment>))}
        {working && liveText && (
          <div className="flex gap-3" aria-live="polite" aria-label="Kojy is writing">
            <span className="kj-face mt-0.5" style={{ width: 28, height: 28 }} aria-hidden="true" />
            <div className="max-w-[88%] min-w-0 text-[15px] text-ink leading-relaxed"><RichText text={liveText} /><span className="inline-block w-1.5 h-4 ml-0.5 align-middle bg-co/60 animate-pulse" /></div>
          </div>
        )}
        {working && (
          <div className="flex items-center gap-2 text-xs text-ink-3">
            <span className="inline-block w-2 h-2 rounded-full bg-co animate-pulse" />
            {state.progress ?? "Working…"}
          </div>
        )}
      </div>

      <div className="px-4 pb-4 pt-2 space-y-2">
        {uploadPct !== null && <p className="text-[13.5px] text-ink-3">{uploadPct < 1 ? `Uploading your code… ${Math.round(uploadPct * 100)}%` : "Unpacking your code…"}</p>}
        {error && <p className="text-[13.5px] text-red-700">{error}</p>}
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Files to send">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center gap-2 bg-white border border-line rounded-lg pl-1.5 pr-1 py-1 text-xs text-ink-2">
                {f.kind === "image"
                  ? <img src={`data:${f.mime};base64,${f.data}`} alt="" className="w-8 h-8 object-cover rounded" />
                  : <span aria-hidden="true">📄</span>}
                <span className="max-w-[12rem] truncate">{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                  className="w-5 h-5 rounded text-ink-3 hover:text-ink hover:bg-ink/[0.05]">×</button>
              </li>
            ))}
          </ul>
        )}
        <form className="flex gap-2 items-end" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          {!jsBot && (
            <>
              <input ref={fileInput} type="file" multiple accept={`${project ? ".zip,application/zip," : ""}image/*,.py,.txt,.log,.json,.md,.toml,.yml,.yaml,.js,.ts,.cfg,.ini,.csv`} className="hidden"
                aria-label="Attach files"
                onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; void attach(list); }} />
              <button type="button" title={project ? "Attach a screenshot, a file, or your code (.zip)" : "Attach a screenshot or a file"} aria-label="Attach a file" disabled={uploading} onClick={() => fileInput.current?.click()}
                className="h-11 w-11 inline-flex items-center justify-center bg-white border border-line-strong rounded-[10px] text-ink-2 hover:text-ink hover:border-[#B4BACB] disabled:opacity-50">
                {uploading ? "…" : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" /></svg>}
              </button>
            </>
          )}
          <textarea ref={textArea} value={text} onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              // A pasted screenshot (or copied file) is attached; pasted text stays text.
              const pasted = [...e.clipboardData.files];
              if (!pasted.length || jsBot) return;
              e.preventDefault();
              void attach(pasted.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `screenshot-${Date.now()}${i ? `-${i}` : ""}.png`, { type: f.type }))));
            }} rows={Math.min(6, Math.max(1, text.split("\n").length))}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(text); } }}
            placeholder={working ? "Kojy is working — you can still add a message" : project || jsBot ? "Ask Kojy to build, fix or explain something…" : "Ask Kojy about your bots…"}
            aria-label="Message to Kojy"
            className="flex-1 resize-none bg-white border border-line-strong rounded-2xl px-4 py-2.5 text-[15.5px] text-ink placeholder:text-ink-3 shadow-[0_8px_24px_-18px_rgba(15,18,34,0.35)] focus:outline-none focus:border-co focus:ring-[3px] focus:ring-[#E2E8FF]" maxLength={8000} />
          {working
            ? <button type="button" onClick={stop} className="h-11 px-4 bg-white border border-[#F0C7C7] text-[#B42323] text-[14.5px] font-semibold rounded-[10px] hover:bg-[#FDF3F3]">Stop</button>
            : <button type="submit" disabled={!text.trim() && !files.length} className="h-11 px-5 bg-co text-white text-[14.5px] font-semibold rounded-[10px] shadow-glow-primary hover:bg-co-press disabled:opacity-40 disabled:shadow-none">Send</button>}
        </form>
      </div>
    </div>
  );
}

/**
 * Composer-style progress for the current task: Plan → Write code → Check &
 * test → Live, worked out from Kojy's tool calls since the owner's last
 * message. Only shown while Kojy is building something.
 */
function BuildProgress({ messages, working }: { messages: Msg[]; working: boolean }) {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "user" && messages[i]!.kind === "text") { start = i; break; }
  const tools = messages.slice(start).filter((m) => m.role === "tool");
  const did = (names: string[], okOnly = true) => tools.some((t) => names.includes(t.tool ?? "") && (!okOnly || t.ok !== false));
  const building = did(["write_file", "edit_file", "propose_plan", "test_in_room"], false);
  if (!building) return null;
  const stages = [
    { label: "Plan", done: did(["propose_plan", "write_file", "edit_file"]) },
    { label: "Write code", done: did(["write_file", "edit_file"]) },
    { label: "Check & test", done: did(["test_in_room"]) && tools.filter((t) => t.tool === "test_in_room").at(-1)?.ok !== false },
    { label: "Live", done: did(["bot_control"]) },
  ];
  const current = stages.findIndex((x) => !x.done);
  return (
    <div className="px-4 py-2 border-b border-line flex items-center gap-1.5 text-[11px] overflow-x-auto">
      {stages.map((st, i) => (
        <span key={st.label} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className={clsx("px-2 py-0.5 rounded-full border",
            st.done ? "border-co/40 text-co-ink bg-co/10"
              : i === current && working ? "border-sky-400/40 text-sky-700 animate-pulse" : "border-line text-ink-3")}>
            {st.done ? "✓ " : ""}{st.label}
          </span>
          {i < stages.length - 1 && <span className="text-ink-3">→</span>}
        </span>
      ))}
    </div>
  );
}

function StudioToolbar({ working, onCleared, jsBot }: { working: boolean; onCleared: () => void; jsBot?: { id: string; name: string } | undefined }) {
  const clear = trpc.studio.chatClear.useMutation({ onSuccess: onCleared });
  const clearJs = trpc.studio.jsChatClear.useMutation({ onSuccess: onCleared });
  return (
    <div className="px-4 py-2 border-b border-line flex items-center text-xs relative">
      <span className="text-ink-3">{jsBot ? `${jsBot.name} — JavaScript bot` : "Studio chat — about all your bots"}</span>
      <div className="ml-auto flex items-center gap-3">
        <AiUsageCircle />
        <button className="text-ink-3 hover:text-ink disabled:opacity-40" disabled={working || clear.isPending || clearJs.isPending}
          onClick={() => {
            if (!window.confirm("Start a new chat? Kojy keeps what it learned.")) return;
            if (jsBot) clearJs.mutate({ id: jsBot.id }); else clear.mutate();
          }}>New chat</button>
      </div>
    </div>
  );
}

// ── toolbar: undo, auto-fix, new chat ────────────────────────────────────────

function ChatToolbar({ project, working, onCleared, onIdeas }: { project: Project; working: boolean; onCleared: () => void; onIdeas: () => void }) {
  const utils = trpc.useUtils();
  const [showUndo, setShowUndo] = useState(false);
  const [panel, setPanel] = useState<"search" | "memory" | null>(null);
  useEffect(() => {
    const open = () => setShowUndo(true);
    window.addEventListener("kojy:undo", open);
    return () => window.removeEventListener("kojy:undo", open);
  }, []);
  const snapshots = trpc.projects.snapshots.useQuery({ id: project.id }, { enabled: showUndo });
  const [preview, setPreview] = useState<string | null>(null);
  const diff = trpc.projects.snapshotDiff.useQuery({ id: project.id, snapshotId: preview ?? "0" }, { enabled: showUndo && !!preview, retry: false });
  const restore = trpc.projects.restoreSnapshot.useMutation({ onSuccess: () => { setShowUndo(false); void utils.projects.invalidate(); } });
  const autoFix = trpc.projects.setAutoFix.useMutation({ onSuccess: () => void utils.projects.get.invalidate({ id: project.id }) });
  const checkup = trpc.projects.setDailyCheckup.useMutation({ onSuccess: () => void utils.projects.get.invalidate({ id: project.id }) });
  // Show the new value right away; the server's answer follows a moment later.
  const autoFixOn = autoFix.isPending ? autoFix.variables?.autoFix ?? project.autoFix : project.autoFix;
  const checkupOn = checkup.isPending ? checkup.variables?.dailyCheckup ?? project.dailyCheckup : project.dailyCheckup;
  const clear = trpc.projects.chatClear.useMutation({ onSuccess: onCleared });
  const newChat = () => { if (!working && !clear.isPending && window.confirm("Start a new chat? Kojy keeps what it learned about this bot and the work history.")) clear.mutate({ id: project.id }); };
  useShortcut("N", newChat);

  return (
    <div className="px-4 py-2 border-b border-line flex flex-wrap items-center gap-3 text-xs relative">
      <label className="flex items-center gap-1.5 text-ink-2 cursor-pointer" title="When the bot crashes with an error or freezes, Kojy fixes the code right away, tests it and restarts the bot — every time, no approval needed. To stay safe from anything a room visitor typed, an automatic fix never deletes files, touches the bot's data, packages or secrets, or adds internet or secret access; it finds another way. KojyAI checks every fix itself (the code loads, the crash replayed in a test room is gone, saved tests still pass, the bot gets back into its room) and undoes one that fails; if the bot crashes again within 15 minutes of a fix, the code goes back and Kojy starts a new fix.">
        <input type="checkbox" checked={autoFixOn} onChange={(e) => autoFix.mutate({ id: project.id, autoFix: e.target.checked })} />
        Auto-fix crashes
      </label>
      <label className="flex items-center gap-1.5 text-ink-2 cursor-pointer" title="Once a day Kojy looks at the bot's errors and fixes them right away. It only uses the AI when there are errors.">
        <input type="checkbox" checked={checkupOn} onChange={(e) => checkup.mutate({ id: project.id, dailyCheckup: e.target.checked })} />
        Daily check-up
      </label>
      <div className="ml-auto flex items-center gap-2">
        <AiUsageCircle />
        <button className="text-ink-3 hover:text-ink disabled:opacity-40" disabled={working} onClick={onIdeas}>💡 Ideas</button>
        <WorkHistoryButton projectId={project.id} />
        <button className="text-ink-3 hover:text-ink" onClick={() => setPanel((p) => (p === "search" ? null : "search"))} aria-expanded={panel === "search"}>🔍 Search</button>
        <button className="text-ink-3 hover:text-ink" onClick={() => setPanel((p) => (p === "memory" ? null : "memory"))} aria-expanded={panel === "memory"}>🧠 What Kojy knows</button>
        <button className="text-ink-3 hover:text-ink disabled:opacity-40" disabled={working} onClick={() => setShowUndo((v) => !v)}>↶ Undo AI changes</button>
        <button className="text-ink-3 hover:text-ink disabled:opacity-40" disabled={working || clear.isPending} title="New chat (Shift+N)" onClick={newChat}>New chat</button>
      </div>
      {panel === "search" && <ChatSearch projectId={project.id} onClose={() => setPanel(null)} />}
      {panel === "memory" && <MemoryPanel projectId={project.id} onClose={() => setPanel(null)} />}
      {showUndo && (
        <div className="absolute right-4 top-full mt-1 z-10 w-[26rem] max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto bg-white border border-line rounded-lg p-2 shadow-xl space-y-1"
          onKeyDown={(e) => { if (e.key === "Escape") setShowUndo(false); }}>
          <div className="flex items-start gap-2 px-1 pb-1">
            <p className="flex-1 text-ink-3">Put the code back to how it was before a change (your bot's data is never touched). Preview first to see what would change.</p>
            <button onClick={() => setShowUndo(false)} title="Close" aria-label="Close" className="text-ink-3 hover:text-ink">✕</button>
          </div>
          {snapshots.isLoading && <p className="px-1 text-ink-3">Loading…</p>}
          {snapshots.data?.length === 0 && <p className="px-1 text-ink-3">No saved versions yet.</p>}
          {snapshots.data?.map((s) => (
            <div key={s.id} className="rounded hover:bg-ink/[0.03]">
              <button onClick={() => setPreview(preview === s.id ? null : s.id)} className="w-full text-left px-2 py-1.5 text-ink-2">
                <span className="block truncate">{s.reason || "Saved version"}</span>
                <span className="text-ink-3">{new Date(s.createdAt).toLocaleString()} · {s.files} file{s.files === 1 ? "" : "s"} · {preview === s.id ? "hide" : "preview"}</span>
              </button>
              {preview === s.id && (
                <div className="px-2 pb-2 space-y-2">
                  {diff.isLoading && <p className="text-ink-3">Comparing…</p>}
                  {diff.isError && <p className="text-red-700">{diff.error.message}</p>}
                  {diff.data && diff.data.files.length === 0 && <p className="text-ink-3">The code is the same as this version — nothing would change.</p>}
                  {diff.data?.files.map((f) => (
                    <details key={f.path} className="text-ink-2">
                      <summary className="cursor-pointer font-mono">
                        {f.change === "added" ? "＋ brings back " : f.change === "removed" ? "✕ removes " : "✎ "}{f.path}
                        {f.change === "modified" && <span className="text-ink-3"> (restoring: +{f.added} −{f.removed} lines)</span>}
                      </summary>
                      {f.diff && <div className="mt-1"><DiffView diff={f.diff} /></div>}
                    </details>
                  ))}
                  {!!diff.data?.more && <p className="text-ink-3">…and {diff.data.more} more files</p>}
                  <button disabled={restore.isPending || (diff.data?.files.length === 0)}
                    onClick={() => { if (window.confirm(`Restore the code from ${new Date(s.createdAt).toLocaleString()}?`)) restore.mutate({ id: project.id, snapshotId: s.id }); }}
                    className="px-3 py-1 rounded bg-co text-white font-semibold disabled:opacity-40">{restore.isPending ? "Restoring…" : "Restore this version"}</button>
                </div>
              )}
            </div>
          ))}
          {restore.isError && <p className="px-1 text-red-700">{restore.error.message}</p>}
        </div>
      )}
    </div>
  );
}

// ── messages ─────────────────────────────────────────────────────────────────

/**
 * Kojy's replies as light markdown: ``` code blocks, `inline code`, **bold**,
 * *italic*, "- " and "1. " lists, "#" headings and [links](https://…).
 * Built from React elements — never raw HTML — and only http(s) links.
 */
const PANEL = "absolute right-4 top-full mt-1 z-10 w-[28rem] max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto bg-white border border-line rounded-lg p-3 shadow-xl space-y-2 text-xs";

/** Step 22: find words in this bot's chat. */
function ChatSearch({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const found = trpc.projects.chatSearch.useQuery({ id: projectId, q: asked }, { enabled: asked.length >= 2 });
  return (
    <div className={PANEL} role="dialog" aria-label="Search this chat" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setAsked(q.trim()); }}>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words from an old message…" aria-label="Search words"
          className="flex-1 border border-line-strong rounded-md px-2 py-1.5 text-sm" />
        <button type="submit" disabled={q.trim().length < 2} className="px-3 rounded-md bg-co text-white disabled:opacity-40">Search</button>
      </form>
      {found.isFetching && <p className="text-ink-3">Searching…</p>}
      {found.data?.length === 0 && <p className="text-ink-3">Nothing found for "{asked}".</p>}
      <ul className="space-y-1.5">
        {found.data?.map((r) => (
          <li key={r.id} className="border border-line rounded-md px-2 py-1.5">
            <p className="text-ink-3">{r.role === "user" ? "You" : "Kojy"} · {new Date(r.createdAt).toLocaleString()}</p>
            <p className="text-ink-2">{r.snippet}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Step 22: the notes Kojy keeps about this bot (and all bots), to read and correct. */
function MemoryPanel({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const utils = trpc.useUtils();
  const list = trpc.projects.memories.useQuery({ id: projectId });
  const done = () => void utils.projects.memories.invalidate({ id: projectId });
  const save = trpc.projects.memorySave.useMutation({ onSuccess: () => { setEditing(null); setAdding(""); done(); } });
  const remove = trpc.projects.memoryDelete.useMutation({ onSuccess: done });
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [adding, setAdding] = useState("");
  return (
    <div className={PANEL} role="dialog" aria-label="What Kojy knows" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <p className="text-ink-2">What Kojy keeps in mind about this bot. Fix a wrong note once here and Kojy stops assuming it. Notes you write are kept for good.</p>
      {list.isLoading && <p className="text-ink-3">Loading…</p>}
      {list.data?.length === 0 && <p className="text-ink-3">No notes yet. Kojy writes them as it learns about the bot.</p>}
      {(save.error ?? remove.error) && <p className="text-red-700">{(save.error ?? remove.error)!.message}</p>}
      <ul className="space-y-1.5">
        {list.data?.map((n) => (
          <li key={n.id} className="border border-line rounded-md px-2 py-1.5">
            {editing?.id === n.id ? (
              <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: projectId, memoryId: n.id, content: editing.text }); }}>
                <textarea value={editing.text} onChange={(e) => setEditing({ id: n.id, text: e.target.value })} rows={3} aria-label="Note"
                  className="w-full border border-line-strong rounded px-2 py-1 text-sm" maxLength={500} />
                <div className="flex gap-2"><button type="submit" disabled={save.isPending} className="px-2 py-1 rounded bg-co text-white">Save</button>
                  <button type="button" onClick={() => setEditing(null)} className="px-2 py-1 text-ink-3">Cancel</button></div>
              </form>
            ) : (
              <div className="flex gap-2 items-start">
                <p className="flex-1 text-ink-2">{n.content}<span className="block text-ink-3">{n.source === "owner" ? "written by you" : "Kojy's note"}{n.projectId === null ? " · for all your bots" : ""}</span></p>
                <button type="button" className="text-ink-3 hover:text-ink" onClick={() => setEditing({ id: n.id, text: n.content })} aria-label="Edit note">✎</button>
                <button type="button" className="text-ink-3 hover:text-red-700" aria-label="Delete note"
                  onClick={() => { if (window.confirm("Delete this note? Kojy will no longer know it.")) remove.mutate({ id: projectId, memoryId: n.id }); }}>✕</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (adding.trim().length >= 3) save.mutate({ id: projectId, content: adding.trim() }); }}>
        <input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a note, e.g. The room's currency is gold bars" aria-label="New note"
          className="flex-1 border border-line-strong rounded-md px-2 py-1.5 text-sm" maxLength={500} />
        <button type="submit" disabled={adding.trim().length < 3 || save.isPending} className="px-3 rounded-md bg-co text-white disabled:opacity-40">Add</button>
      </form>
    </div>
  );
}

/** Step 22: quick buttons under Kojy's last answer. */
function AnswerActions({ m, send, retry }: { m: Msg; send: (text: string) => void; retry: () => void }) {
  const btn = "px-2 py-1 rounded-md border border-line text-[11.5px] text-ink-2 hover:text-ink hover:border-line-strong";
  return (
    <div className="flex flex-wrap gap-1.5 pl-10 -mt-1" role="group" aria-label="Quick actions">
      <button type="button" className={btn} onClick={() => send("Run the bot and tell me if it starts properly.")}>▶ Run it</button>
      <button type="button" className={btn} onClick={() => send("Test every command (test_commands) and tell me what fails.")}>🧪 Test it</button>
      <button type="button" className={btn} onClick={() => send("Show me what you changed in your last request (show_changes).")}>Show the change</button>
      <button type="button" className={btn} onClick={() => window.dispatchEvent(new Event("kojy:undo"))}>↶ Undo</button>
      {m.ai && <button type="button" className={btn} onClick={retry} title={`Ask again; another AI than ${m.ai.label} answers`}>↻ Try again with another AI</button>}
    </div>
  );
}

/** Step 22: a code block with a Copy button. */
function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined);
  return (
    <div className="relative group my-2">
      <pre className="p-2 pr-14 bg-ink/[0.04] rounded text-xs overflow-x-auto font-mono">{code}</pre>
      <button type="button" onClick={copy} aria-label="Copy code"
        className="absolute top-1 right-1 px-1.5 py-0.5 rounded border border-line bg-white text-[11px] text-ink-2 hover:text-ink opacity-80 group-hover:opacity-100">
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function RichText({ text }: { text: string }) {
  const parts = text.split(/```(?:[\w+-]+)?\n?/);
  return (
    <>
      {parts.map((p, i) => i % 2
        ? <CodeBlock key={i} code={p.replace(/\n$/, "")} />
        : <MarkdownBlocks key={i} text={p} />)}
    </>
  );
}

export function MarkdownBlocks({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push(<p key={`p${blocks.length}`} className="whitespace-pre-wrap">{inline(para.join("\n"))}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, n) => <li key={n}>{inline(it)}</li>);
    blocks.push(list.ordered
      ? <ol key={`l${blocks.length}`} className="list-decimal pl-5 space-y-0.5">{items}</ol>
      : <ul key={`l${blocks.length}`} className="list-disc pl-5 space-y-0.5">{items}</ul>);
    list = null;
  };
  for (const line of text.split("\n")) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,4}\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else if (heading) {
      flushPara(); flushList();
      blocks.push(<p key={`h${blocks.length}`} className="font-semibold text-ink">{inline(heading[1]!)}</p>);
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara(); flushList();
  return <div className="space-y-2">{blocks}</div>;
}

/** `code`, **bold**, *italic* and [text](https://link) inside one paragraph. */
export function inline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = out.length;
    if (m[1] !== undefined) out.push(<code key={k} className="px-1 rounded bg-ink/[0.04] font-mono text-[0.85em]">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k} className="font-semibold text-ink">{m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{m[3]}</em>);
    else out.push(<a key={k} href={m[5]} target="_blank" rel="noopener noreferrer nofollow" className="text-co-ink underline">{m[4]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A line diff ("@@ line N @@", " kept", "-removed", "+added") with colours. */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-80 overflow-auto bg-ink/[0.04] rounded p-2 font-mono text-[11px] leading-snug">
      {diff.split("\n").map((l, i) => (
        <div key={i} className={clsx("whitespace-pre-wrap break-all",
          l.startsWith("@@") ? "text-sky-700 pt-1" : l.startsWith("+") ? "text-emerald-700 bg-emerald-500/10" : l.startsWith("-") ? "text-red-700 bg-red-500/10" : "text-ink-3")}>
          {l || " "}
        </div>
      ))}
    </pre>
  );
}

const PANEL_LABEL: Record<string, string> = {
  console: "Console", code: "Code", data: "Data", secrets: "Secrets", settings: "Settings", analytics: "Analytics", status: "Server status",
};
// Studio cards that point at a whole page rather than a bot panel.
const PANEL_PAGE: Record<string, string> = { analytics: "/analytics", status: "/infrastructure" };

function MessageView({ m, projectId, onResolved, onPanel, onOpenBot, onDraft }: {
  m: Msg; projectId: string | null; onResolved: (id: number, saved: string[], extra?: Record<string, unknown>) => void;
  onPanel?: ((panel: string) => void) | undefined; onOpenBot: (kind: string, id: string) => void; onDraft?: ((text: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (m.kind === "ui" && m.card) {
    const c = m.card;
    return (
      <div className="text-xs space-y-1">
        <p className="text-ink-3">✓ {m.summary}</p>
        {c.openBot && (
          <button onClick={() => onOpenBot(c.openBot!.kind, c.openBot!.id)} className="px-3 py-1.5 rounded-lg border border-co/40 text-co-ink hover:bg-co/10">
            Open {c.openBot.name}'s chat →
          </button>
        )}
        {c.panel && (
          <button onClick={() => (projectId && onPanel ? onPanel(c.panel!) : navigate(PANEL_PAGE[c.panel!] ?? "/analytics"))}
            className="px-3 py-1.5 rounded-lg border border-line-strong text-ink-2 hover:bg-ink/[0.04]">
            Show {PANEL_LABEL[c.panel] ?? c.panel} →
          </button>
        )}
      </div>
    );
  }

  if (m.role === "user" && m.kind === "text") {
    return (
      <div className="flex justify-end"><div className="max-w-[86%] bg-co text-white rounded-2xl rounded-br-[4px] px-3.5 py-2.5 text-[15px] leading-relaxed [&_a]:text-white [&_a]:underline [&_code]:bg-white/15 [&_code]:text-white">
        <RichText text={m.content} />
        {m.attachments?.length ? <p className="mt-1 text-xs text-white/80">{m.attachments.map((a) => `${a.kind === "image" ? "📷" : "📄"} ${a.name}`).join("  ·  ")}</p> : null}
      </div></div>
    );
  }
  if (m.kind === "report" && m.card?.report && projectId) {
    return (
      <div className="space-y-1">
        {m.role !== "tool" && <p className="text-xs text-ink-3">{m.content.split("\n")[0]}</p>}
        <ReportCard report={m.card.report} projectId={projectId} compact />
      </div>
    );
  }
  if (m.kind === "checkup") {
    return (
      <div className="border border-sky-500/30 bg-sky-500/5 rounded-lg px-3 py-2 text-xs">
        <button className="text-sky-700" onClick={() => setOpen((v) => !v)}>🩺 Daily check-up found errors — Kojy is looking into them {open ? "▾" : "▸"}</button>
        {open && <pre className="mt-2 whitespace-pre-wrap text-sky-700 font-mono">{m.content}</pre>}
      </div>
    );
  }
  if (m.kind === "crash") {
    return (
      <div className="border border-amber-500/30 bg-amber-500/5 rounded-lg px-3 py-2 text-xs">
        <button className="text-amber-700" onClick={() => setOpen((v) => !v)}>⚠ The bot kept crashing — Kojy is fixing it automatically {open ? "▾" : "▸"}</button>
        {open && <pre className="mt-2 whitespace-pre-wrap text-amber-700 font-mono">{m.content}</pre>}
      </div>
    );
  }
  if (m.role === "user") {
    // App events ("secrets saved", "code restored"): shown small, without the AI-facing instructions.
    return <p className="text-center text-[11px] text-ink-3">{m.content.replace(/ (Test them|Restart the bot|Read it again|Files you read|Go ahead|Stop and).*$/, "")}</p>;
  }
  if (m.kind === "todo" && m.card?.items?.length) {
    const items = m.card.items;
    return (
      <div className="border border-line-strong rounded-lg px-3 py-2 text-xs">
        <p className="text-ink-3 mb-1">Kojy's checklist · {items.filter((t) => t.done).length} of {items.length} done</p>
        <ul className="space-y-0.5">
          {items.map((t, i) => <li key={i} className={t.done ? "text-ink-3 line-through" : "text-ink-2"}>{t.done ? "☑" : "☐"} {t.step}</li>)}
        </ul>
      </div>
    );
  }
  if (m.kind === "plan" && m.card && projectId) return <PlanCardView m={m} projectId={projectId} onResolved={onResolved} onDraft={onDraft} />;
  if (m.kind === "secret_request" && m.card && projectId) return <SecretCard m={m} projectId={projectId} onResolved={onResolved} />;
  if (m.role === "tool") {
    return (
      <div className="text-xs">
        <button onClick={() => setOpen((v) => !v)} className={`text-left ${m.ok === false ? "text-amber-700" : "text-ink-3"} hover:text-ink-2`}>
          {m.ok === false ? "✗" : "✓"} {m.summary ?? m.tool} {m.diff ? <span className="text-ink-3">· {open ? "hide" : "see"} the change</span> : null} {open ? "▾" : "▸"}
        </button>
        {m.media?.length ? <MediaStrip items={m.media} /> : null}
        {open && (m.diff
          ? <div className="mt-1 ml-4"><DiffView diff={m.diff} /></div>
          : <pre className="mt-1 ml-4 max-h-80 overflow-auto whitespace-pre-wrap bg-ink/[0.04] rounded p-2 font-mono text-[11px] text-ink-2">{m.content}</pre>)}
      </div>
    );
  }
  if (m.kind === "error") return <p className="text-sm text-red-700">⚠ {m.content}</p>;
  if (m.kind === "event") return <p className="text-xs text-ink-3 whitespace-pre-line">{m.content}</p>;
  return (
    <div className="flex gap-3">
      <span className="kj-face mt-0.5" style={{ width: 28, height: 28 }} aria-hidden="true" />
      <div className="max-w-[88%] min-w-0 text-[15px] text-ink leading-relaxed">
        {m.ai?.handoff && <p className="mb-1 text-xs text-amber-700">↪ {m.ai.handoff}</p>}
        <RichText text={m.content} />
        {m.ai && <p className="mt-1 text-[11px] text-ink-3" title="The AI that wrote this answer">{m.ai.label}</p>}
      </div>
    </div>
  );
}

/** Pictures and videos Kojy made for the owner (screenshots, rendered videos): shown right in the chat, click a picture to open it full size. */
function MediaStrip({ items }: { items: NonNullable<Msg["media"]> }) {
  return (
    <div className="mt-2 ml-4 flex flex-wrap gap-3">
      {items.map((it) => (
        <figure key={it.url} className="max-w-full">
          {it.kind === "video"
            ? <video src={it.url} controls preload="metadata" playsInline className="max-h-[420px] max-w-full rounded-lg border border-line-strong bg-black" />
            : <a href={it.url} target="_blank" rel="noreferrer"><img src={it.url} alt={it.caption ?? it.name} loading="lazy" className="max-h-[420px] max-w-full rounded-lg border border-line-strong object-contain bg-white" /></a>}
          <figcaption className="mt-1 text-[11px] text-ink-3">
            {it.caption ?? it.name}{it.width && it.height ? ` · ${it.width}×${it.height}` : ""}{it.seconds ? ` · ${it.seconds}s` : ""} · <a className="underline" href={it.url} download={it.name}>download</a>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

function PlanCardView({ m, projectId, onResolved, onDraft }: {
  m: Msg; projectId: string; onResolved: (id: number, saved: string[], extra?: Record<string, unknown>) => void; onDraft?: ((text: string) => void) | undefined;
}) {
  const card = m.card!;
  const approve = trpc.projects.chatApprovePlan.useMutation({ onSuccess: () => onResolved(m.id, []) });
  const reject = trpc.projects.chatRejectPlan.useMutation({ onSuccess: () => onResolved(m.id, [], { rejected: true }) });
  const busy = approve.isPending || reject.isPending;
  return (
    <div className="max-w-lg border border-line-strong bg-ink/[0.03] rounded-xl p-4 space-y-3">
      <p className="text-sm text-ink">📋 {card.title ?? "Plan"}</p>
      <ol className="list-decimal list-inside space-y-1 text-sm text-ink-2">
        {(card.steps ?? []).map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {card.resolved ? (
        card.rejected ? <p className="text-xs text-ink-3">✕ Declined</p> : <p className="text-xs text-co-ink">✓ Approved</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button disabled={busy} onClick={() => approve.mutate({ id: projectId, messageId: m.id })}
            className="px-4 py-1.5 bg-co text-white text-sm font-semibold rounded-lg disabled:opacity-40">{approve.isPending ? "…" : "Approve"}</button>
          {onDraft && (
            <button disabled={busy} onClick={() => onDraft("Change the plan: ")}
              className="px-3 py-1.5 border border-line-strong text-ink-2 text-sm rounded-lg hover:bg-ink/[0.04] disabled:opacity-40">Change…</button>
          )}
          <button disabled={busy} onClick={() => reject.mutate({ id: projectId, messageId: m.id })}
            className="px-3 py-1.5 text-ink-3 text-sm rounded-lg hover:text-red-700 disabled:opacity-40">{reject.isPending ? "…" : "Decline"}</button>
        </div>
      )}
      {(approve.error ?? reject.error) && <p className="text-xs text-red-700">{(approve.error ?? reject.error)!.message}</p>}
    </div>
  );
}

function SecretCard({ m, projectId, onResolved }: { m: Msg; projectId: string; onResolved: (id: number, saved: string[]) => void }) {
  const card = m.card!;
  const [values, setValues] = useState<Record<string, string>>({});
  const save = trpc.projects.chatSubmitSecrets.useMutation({ onSuccess: (r) => onResolved(m.id, r.saved) });

  if (card.resolved) {
    return <p className="text-xs text-co-ink">🔒 Secrets saved: {(card.saved ?? card.secrets.map((s) => s.name)).join(", ")}</p>;
  }
  return (
    <form className="max-w-lg border border-co/30 bg-co/5 rounded-xl p-4 space-y-3"
      onSubmit={(e) => { e.preventDefault(); save.mutate({ id: projectId, messageId: m.id, values }); }}>
      <p className="text-sm text-ink">🔒 Your bot needs these secrets</p>
      <p className="text-[11px] text-ink-3">They're encrypted and handed to your bot as environment variables. Kojy never sees the values.</p>
      {card.secrets.map((s) => (
        <label key={s.name} className="block space-y-1">
          <span className="text-xs font-mono text-ink">{s.name}{s.alreadySet && <span className="text-ink-3 font-sans"> (already set — leave blank to keep)</span>}</span>
          <span className="block text-[11px] text-ink-3">{s.description}</span>
          <input type="password" autoComplete="off" value={values[s.name] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [s.name]: e.target.value }))}
            className="w-full bg-ink/[0.04] border border-line rounded-lg px-3 py-1.5 text-sm font-mono text-ink focus:outline-none focus:border-co/40" />
        </label>
      ))}
      {save.isError && <p className="text-xs text-red-700">{save.error.message}</p>}
      <button disabled={save.isPending || !Object.values(values).some((v) => v.trim())}
        className="px-4 py-1.5 bg-co text-white text-sm font-semibold rounded-lg disabled:opacity-40">
        {save.isPending ? "Saving…" : "Save secrets"}
      </button>
    </form>
  );
}
