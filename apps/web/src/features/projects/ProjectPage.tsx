/**
 * Project page — code editor, console, secrets and settings for one hosted
 * Python bot.
 * OWNERSHIP: apps/web/src/features/projects
 *
 * The console polls projects.getLogs with a byte cursor (cheap: only new
 * lines come back), so it works without a WebSocket.
 */

import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { trpc, trpcClient, type RouterOutputs } from "../../lib/trpc";
import { MAX_ZIP_MB, uploadBotZip, zipProblem } from "../../lib/uploadZip";
import { StatusBadge } from "./StatusBadge";
import { ProblemsButton } from "./Problems";
import { ChecksTab } from "./ChecksTab";
import { AboutTab } from "./AboutTab";
import { RoomTab, isLauncherBot } from "./RoomTab";
import { DiscordTab, useIsDiscord } from "./DiscordTab";
import { WebAddressSection } from "./WebAddressSection";
import { JobsSection } from "./JobsSection";
import { AlertsSection } from "./AlertsSection";
import { PublicPageSection } from "./PublicPageSection";
import { HistorySection } from "./HistorySection";
import { useShortcut } from "../../lib/shortcuts";
import { useDark } from "../../lib/theme";
import { VersionsSection } from "./VersionsSection";
import { ResourcesBar } from "./ResourcesBar";
import { CopiesSection } from "./CopiesSection";
// Step 42: the charts load only when the Stats panel opens.
const BotStats = lazy(() => import("../analytics/AnalyticsPage").then((m) => ({ default: m.BotStats })));
import { TestRoomTab } from "./TestRoomTab";
import { RoomChip } from "./RoomChip";
import { languageFor } from "./languages";

const CodeEditor = lazy(() => import("./CodeEditor"));
import { DataTab } from "./DataTab";
import { ChatTab } from "./ChatTab";
import { HostSection } from "./HostSection";

type Project = RouterOutputs["projects"]["get"];
type LogLine = RouterOutputs["projects"]["getLogs"]["lines"][number];
type Tab = "chat" | "discord" | "room" | "stats" | "about" | "checks" | "test" | "code" | "console" | "data" | "secrets" | "settings";

const input = "w-full bg-ink/[0.03] border border-line rounded-lg px-3 py-2 text-sm text-ink focus:outline-none focus:border-co/40";
const primaryBtn = "inline-flex items-center gap-2 h-10 px-4 bg-co text-white text-[14.5px] font-semibold rounded-[10px] shadow-glow-primary hover:bg-co-press disabled:opacity-50 transition-colors";
const ghostBtn = "inline-flex items-center gap-2 h-10 px-4 bg-white border border-line-strong text-ink text-[14.5px] font-semibold rounded-[10px] hover:border-[#B4BACB] disabled:opacity-50 transition-colors";

export default function ProjectPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const project = trpc.projects.get.useQuery({ id }, { refetchInterval: 4000 });
  const [tab, setTab] = useState<Tab>("chat");
  const isDiscord = useIsDiscord(id);

  if (project.isLoading) return <p className="p-6 text-sm text-ink-3">Loading…</p>;
  if (project.isError || !project.data) {
    return (
      <div className="p-6 space-y-2">
        <p className="text-sm text-red-700">{project.error?.message ?? "Project not found"}</p>
        <button onClick={() => navigate("/projects")} className="text-co-ink text-sm hover:underline">← Back to projects</button>
      </div>
    );
  }
  const p = project.data;

  return (
    <div className="h-full flex flex-col min-h-0">
      <Header project={p} />
      <div className="flex gap-1 px-4 border-b border-line">
        {(["chat", ...(isLauncherBot(p.entrypoint) ? ["room", "stats"] : []), ...(isDiscord ? ["discord"] : []), "about", "checks", "test", "code", "console", "data", "secrets", "settings"] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-3 py-2 text-sm capitalize border-b-2 -mb-px ${tab === t ? "border-co text-ink" : "border-transparent text-ink-3 hover:text-ink-2"}`}>
            {t}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0">
        {tab === "chat" && <ChatTab project={p} />}
        {tab === "room" && <RoomTab projectId={p.id} running={p.status === "running"} />}
        {tab === "stats" && <><HistorySection projectId={p.id} /><Suspense fallback={null}><BotStats projectId={p.id} /></Suspense></>}
        {tab === "discord" && <DiscordTab projectId={p.id} running={p.status === "running"} />}
        {tab === "about" && <AboutTab projectId={p.id} />}
        {tab === "checks" && <ChecksTab projectId={p.id} />}
        {tab === "test" && <TestRoomTab projectId={p.id} />}
        {tab === "code" && <CodeTab project={p} />}
        {tab === "console" && <ConsoleTab project={p} />}
        {tab === "data" && <DataTab projectId={p.id} hostLabel={p.hostServer ? p.host?.label ?? "its bot host" : null} />}
        {tab === "secrets" && <SecretsTab project={p} />}
        {tab === "settings" && <SettingsTab project={p} />}
      </div>
    </div>
  );
}

// ── header with run controls ─────────────────────────────────────────────────

function RunIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
  );
}

/** Step 39: the secrets Run found missing, asked for in place; then it runs. */
function NeedsSecrets({ projectId, names, onDone }: { projectId: string; names: string[]; onDone: (run: boolean) => void }) {
  const utils = trpc.useUtils();
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setErr(null);
    try {
      for (const n of names) if (values[n]?.trim()) await trpcClient.projects.setSecret.mutate({ id: projectId, key: n, value: values[n].trim() });
      void utils.projects.get.invalidate({ id: projectId });
      onDone(true);
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  };
  return (
    <form role="region" aria-label="Secrets the bot needs" className="basis-full p-3 rounded-lg border border-amber-200 bg-amber-50 space-y-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="text-[13.5px] text-amber-900">The bot reads {names.length === 1 ? "this secret" : "these secrets"} and can't start without {names.length === 1 ? "it" : "them"}. Only you have the values; they're stored encrypted.</p>
      {names.map((n) => (
        <label key={n} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono w-56 shrink-0">{n}</span>
          <input type="password" autoComplete="off" className="flex-1 min-w-[12rem] px-3 py-1.5 rounded-lg border border-line-strong bg-white" aria-label={n}
            value={values[n] ?? ""} onChange={(e) => setValues({ ...values, [n]: e.target.value })} />
        </label>
      ))}
      {err && <p className="text-xs text-red-700">{err}</p>}
      <div className="flex gap-2">
        <button className={primaryBtn} disabled={saving || !names.every((n) => values[n]?.trim())}>{saving ? "Saving…" : "Save and run"}</button>
        <button type="button" className={ghostBtn} onClick={() => onDone(true)}>Run without them</button>
        <button type="button" className={ghostBtn} onClick={() => onDone(false)}>Cancel</button>
      </div>
    </form>
  );
}

export function Header({ project }: { project: Project }) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const refresh = () => { void utils.projects.get.invalidate({ id: project.id }); void utils.projects.list.invalidate(); };
  // Step 39: Run first checks for needed secrets; missing ones are asked for right here.
  const [needs, setNeeds] = useState<string[] | null>(null);
  const start = trpc.projects.start.useMutation({ onSuccess: (r) => { if ("missingSecrets" in r && r.missingSecrets?.length) setNeeds(r.missingSecrets); else { setNeeds(null); refresh(); } } });
  const stop = trpc.projects.stop.useMutation({ onSuccess: refresh });
  const restart = trpc.projects.restart.useMutation({ onSuccess: refresh });
  const error = start.error ?? stop.error ?? restart.error;
  const wantsRunning = project.desiredState === "running";
  const busy = start.isPending || stop.isPending || restart.isPending;
  useShortcut("R", () => { if (!busy) { if (wantsRunning) restart.mutate({ id: project.id }); else start.mutate({ id: project.id, checkSecrets: true }); } });
  useShortcut("S", () => { if (!busy && wantsRunning) stop.mutate({ id: project.id }); });

  return (
    <div className="px-6 py-3.5 flex flex-wrap items-center gap-x-3.5 gap-y-2 bg-white border-b border-line">
      <button onClick={() => navigate("/studio")} aria-label="Back to Studio" className="md:hidden -ml-2 w-9 h-9 inline-flex items-center justify-center rounded-lg text-ink-2 hover:bg-ink/[0.04]">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
      </button>
      <h1 className="font-display text-[21px] font-extrabold tracking-[-0.02em] text-ink truncate">{project.name}</h1>
      <StatusBadge status={project.status} />
      {/* "Running" only says the process is up: whether the bot is really in its room is said next to it. */}
      <RoomChip room={project.room} roomName={project.roomName} note={project.presenceNote} checkedAt={project.presenceAt} />
      {project.statusMessage && <span className="text-[13.5px] text-ink-2 truncate max-w-xs">{project.statusMessage}</span>}
      {project.restartCount > 0 && <span className="text-[13.5px] text-amber-700">Restarted {project.restartCount}×</span>}
      <ProblemsButton projectId={project.id} />
      <div className="ml-auto flex gap-2">
        {!wantsRunning
          ? <button className={primaryBtn} disabled={busy} title="Run (Shift+R)" onClick={() => start.mutate({ id: project.id, checkSecrets: true })}><RunIcon d="M7 5l12 7-12 7z" />Run</button>
          : <button className={ghostBtn} disabled={busy} title="Stop (Shift+S)" onClick={() => stop.mutate({ id: project.id })}><RunIcon d="M6 6h12v12H6z" />Stop</button>}
        <button className={ghostBtn} disabled={busy} onClick={() => restart.mutate({ id: project.id })}><RunIcon d="M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4" />Restart</button>
      </div>
      {error && <p className="basis-full text-xs text-red-700">{error.message}</p>}
      {needs && <NeedsSecrets projectId={project.id} names={needs} onDone={(run) => { setNeeds(null); if (run) start.mutate({ id: project.id }); }} />}
      {!project.runnerOnline && (
        <p role="status" className="basis-full text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
          KojyAI's bot runner isn't responding right now, so what this page shows may be out of date. Bots on a bot host keep running.
        </p>
      )}
    </div>
  );
}

// ── code: file tree + editor ─────────────────────────────────────────────────

export function CodeTab({ project, initialFile }: { project: Project; initialFile?: string | null }) {
  const utils = trpc.useUtils();
  const dark = useDark();
  const files = trpc.projects.listFiles.useQuery({ id: project.id });
  const [open, setOpen] = useState<string | null>(initialFile ?? null);
  useEffect(() => { if (initialFile) setOpen(initialFile); }, [initialFile]);
  const [draft, setDraft] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const file = trpc.projects.readFile.useQuery({ id: project.id, path: open ?? "" }, { enabled: !!open, refetchOnWindowFocus: false });
  const save = trpc.projects.writeFile.useMutation({
    onSuccess: () => { void utils.projects.readFile.invalidate({ id: project.id, path: open ?? "" }); setDraft(null); },
  });
  const remove = trpc.projects.deleteFile.useMutation({
    onSuccess: () => { setOpen(null); setDraft(null); void utils.projects.listFiles.invalidate({ id: project.id }); },
  });

  useEffect(() => {
    if (open || !files.data) return;
    const first = files.data.find((f) => !f.isDir && f.path === "main.py") ?? files.data.find((f) => !f.isDir && f.path.endsWith(".py"));
    if (first) setOpen(first.path);
  }, [files.data, open]);

  const shown = useMemo(
    () => (files.data ?? []).filter((f) => !filter || f.path.toLowerCase().includes(filter.toLowerCase())),
    [files.data, filter],
  );
  const dirty = draft !== null && draft !== file.data?.content;

  const newFile = () => {
    const path = window.prompt("New file path (e.g. highrise_bot/extra.py)");
    if (!path) return;
    save.mutate({ id: project.id, path, content: "" }, {
      onSuccess: () => { void utils.projects.listFiles.invalidate({ id: project.id }); setOpen(path); },
    });
  };

  return (
    <div className="h-full flex min-h-0">
      <aside className="w-64 shrink-0 border-r border-line flex flex-col min-h-0">
        <div className="p-2 flex gap-1">
          <input className={`${input} py-1 text-xs`} placeholder="Filter files" aria-label="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className={`${ghostBtn} text-xs px-2`} onClick={newFile} title="New file">+</button>
        </div>
        <div className="flex-1 overflow-y-auto pb-4 text-xs font-mono">
          {files.data?.length === 0 && <p className="px-3 text-ink-3 font-sans">No files yet — upload a zip in Settings.</p>}
          {shown.map((f) => (
            <div key={f.path} style={{ paddingLeft: 8 + (filter ? 0 : (f.path.split("/").length - 1) * 12) }}
              onClick={() => { if (!f.isDir && (!dirty || window.confirm("Discard unsaved changes?"))) { setOpen(f.path); setDraft(null); } }}
              className={`py-0.5 pr-2 truncate ${f.isDir ? "text-ink-3" : "cursor-pointer hover:bg-ink/[0.04]"} ${open === f.path ? "bg-co/10 text-co-ink" : f.isDir ? "" : "text-ink-2"}`}>
              {f.isDir ? "▸ " : ""}{filter ? f.path : f.path.split("/").pop()}
            </div>
          ))}
        </div>
      </aside>
      <section className="flex-1 min-w-0 flex flex-col min-h-0">
        {open ? (
          <>
            <div className="px-3 py-2 flex items-center gap-2 border-b border-line text-xs">
              <span className="font-mono text-ink-2 truncate">{open}{dirty ? " •" : ""}</span>
              <div className="ml-auto flex gap-2">
                <button className={`${ghostBtn} text-xs`} disabled={remove.isPending}
                  onClick={() => { if (window.confirm(`Delete ${open}?`)) remove.mutate({ id: project.id, path: open }); }}>Delete</button>
                <button className={`${primaryBtn} text-xs`} disabled={!dirty || save.isPending}
                  onClick={() => save.mutate({ id: project.id, path: open, content: draft ?? "" })}>
                  {save.isPending ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
            {save.isError && <p className="px-3 py-1 text-xs text-red-700">{save.error.message}</p>}
            {file.isLoading ? <p className="p-4 text-sm text-ink-3">Loading…</p>
              : file.data?.binary ? <p className="p-4 text-sm text-ink-3">This file is binary or over 1 MB, so it can't be edited here.</p>
              : (
                <div className="flex-1 min-h-0"
                  onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (dirty) save.mutate({ id: project.id, path: open, content: draft ?? "" }); } }}>
                  <Suspense fallback={<p className="p-4 text-sm text-ink-3">Opening the editor…</p>}>
                    <CodeEditor path={open} dark={dark} language={languageFor(open)} value={draft ?? file.data?.content ?? ""} onChange={setDraft} />
                  </Suspense>
                </div>
              )}
          </>
        ) : <p className="p-6 text-sm text-ink-3">Pick a file on the left.</p>}
      </section>
    </div>
  );
}

// ── console ──────────────────────────────────────────────────────────────────

// Python's logging writes everything (INFO too) to stderr, so colour by what
// the line says, not just by the stream it came from.
function lineColor(l: LogLine): string {
  if (l.stream === "stderr" && !/(traceback|error|exception|critical|warning|^\s+(file|raise)\b)/i.test(l.line)) return STREAM_COLOR.stdout!;
  return STREAM_COLOR[l.stream] ?? STREAM_COLOR.stdout!;
}

const STREAM_COLOR: Record<string, string> = { stderr: "text-red-700", system: "text-co-ink", stdin: "text-sky-700", stdout: "text-ink-2" };

const isErrorLine = (l: LogLine) => l.stream === "stderr" && /(traceback|error|exception|critical|^\s+(file|raise)\b|^\s*[|+])/i.test(l.line);
/** The exception that ends a traceback, e.g. "KeyError: 'amy'" → "KeyError". */
const EXCEPTION = /^\s*[|+ ]*([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt))\b/;

/**
 * The bot's console. onAskKojy: the "Ask Kojy" button on an error sends a
 * chat message. It names only the error type and the time — never the bot's
 * text — and Kojy reads the lines itself with get_logs, where they're data.
 */
export function ConsoleTab({ project, onAskKojy }: { project: Project; onAskKojy?: ((text: string) => void) | undefined }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [asked, setAsked] = useState<number | null>(null);
  const cursor = useRef<number | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const send = trpc.projects.sendInput.useMutation();

  useEffect(() => {
    let stopped = false;
    cursor.current = undefined;
    setLines([]);
    const poll = async () => {
      try {
        const res = await trpcClient.projects.getLogs.query({ id: project.id, cursor: cursor.current });
        if (stopped) return;
        cursor.current = res.cursor;
        if (res.lines.length) setLines((prev) => [...prev, ...res.lines].slice(-3000));
      } catch { /* keep polling */ }
      if (!stopped) timer = setTimeout(() => void poll(), 1500);
    };
    let timer = setTimeout(() => void poll(), 0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [project.id]);

  // Step 37: "Whole log" searches every kept line on the server, not only the ones loaded here.
  const [wholeLog, setWholeLog] = useState(false);
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(filter.trim()), 400); return () => clearTimeout(t); }, [filter]);
  const found = trpc.projects.searchLogs.useQuery({ id: project.id, q: debounced }, { enabled: wholeLog && debounced.length > 0 });
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const from = wholeLog && q && found.data ? found.data.lines : lines;
    return from.filter((l) => (!errorsOnly || isErrorLine(l)) && (!q || q.split(/\s+/).every((w) => l.line.toLowerCase().includes(w))));
  }, [lines, filter, errorsOnly, wholeLog, found.data]);

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown]);

  const download = async () => {
    // The whole kept log (both files), not only what's loaded here.
    const body = await trpcClient.projects.logText.query({ id: project.id }).then((r) => r.text)
      .catch(() => lines.map((l) => `${new Date(l.ts).toISOString()} [${l.stream}] ${l.line}`).join("\n"));
    const url = URL.createObjectURL(new Blob([body], { type: "text/plain" }));
    Object.assign(document.createElement("a"), { href: url, download: `${project.name.replace(/[^\w.-]+/g, "_") || "bot"}-console.txt` }).click();
    URL.revokeObjectURL(url);
  };

  // Step 22: two sentences about an error, without starting a task.
  const [explained, setExplained] = useState<{ ts: number; text?: string; error?: string } | null>(null);
  const explain = async (l: LogLine) => {
    setExplained({ ts: l.ts });
    // The error with the traceback lines just before it.
    const at = lines.indexOf(l);
    const context = lines.slice(Math.max(0, at - 25), at + 1).filter((x) => x.stream === "stderr").map((x) => x.line).join("\n");
    try {
      const r = await trpcClient.projects.explainError.mutate({ id: project.id, text: context || l.line });
      setExplained({ ts: l.ts, text: r.text });
    } catch (e) { setExplained({ ts: l.ts, error: (e as Error).message }); }
  };

  const ask = (l: LogLine, type: string) => {
    if (!onAskKojy) return;
    setAsked(l.ts);
    const at = new Date(l.ts).toISOString().slice(11, 19);
    onAskKojy(`The console showed a ${type} at ${at} UTC. Read it with get_logs, tell me what causes it, and how we can fix it.`);
  };

  return (
    <div className="h-full flex flex-col min-h-0 p-3 gap-2">
      <ResourcesBar projectId={project.id} running={project.status === "running"} />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input className={`${input} py-1 text-xs flex-1 min-w-[8rem]`} placeholder="Search the console" aria-label="Search the console" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="flex items-center gap-1.5 text-ink-2 cursor-pointer">
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> Errors only
        </label>
        <label className="flex items-center gap-1.5 text-ink-2 cursor-pointer" title="Search every kept line, not only the newest ones">
          <input type="checkbox" checked={wholeLog} onChange={(e) => setWholeLog(e.target.checked)} /> Whole log
          {wholeLog && found.data && debounced && <span className="text-ink-3">({found.data.total} match{found.data.total === 1 ? "" : "es"}{found.data.total > found.data.lines.length ? `, newest ${found.data.lines.length} shown` : ""})</span>}
        </label>
        <button className={`${ghostBtn} text-xs py-1`} type="button" onClick={() => void download()} title="Download the whole kept log as a text file">⬇ Download</button>
      </div>
      <div ref={box} role="region" aria-label="Console output"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="flex-1 min-h-0 overflow-y-auto bg-ink/[0.04] border border-line rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
        {lines.length === 0 && (project.status === "error" && project.statusMessage
          ? <span className="text-red-700">✖ {project.statusMessage}</span>
          : <span className="text-ink-3">No output yet. Press Run to start the bot.</span>)}
        {lines.length > 0 && shown.length === 0 && <span className="text-ink-3">Nothing matches.</span>}
        {shown.map((l, i) => {
          const ex = l.stream === "stderr" ? EXCEPTION.exec(l.line)?.[1] : undefined;
          return (
            <div key={i} className={lineColor(l)}>
              <span className="text-ink-3 select-none">{new Date(l.ts).toLocaleTimeString()} </span>
              {l.stream === "stdin" ? "> " : ""}{l.line}
              {ex && onAskKojy && (
                <button type="button" onClick={() => ask(l, ex)} disabled={asked === l.ts}
                  className="ml-2 px-1.5 rounded border border-co/40 text-co-ink text-[10px] font-sans hover:bg-co/10 disabled:opacity-40 select-none">
                  {asked === l.ts ? "Asked ✓" : "Ask Kojy"}
                </button>
              )}
              {ex && (
                <button type="button" onClick={() => void explain(l)} disabled={explained?.ts === l.ts && !explained.text && !explained.error}
                  className="ml-1 px-1.5 rounded border border-line-strong text-ink-2 text-[10px] font-sans hover:bg-ink/[0.05] disabled:opacity-40 select-none">
                  Explain
                </button>
              )}
              {explained?.ts === l.ts && (
                <div role="note" className="my-1 px-2 py-1.5 rounded border border-line bg-white font-sans text-[12px] text-ink-2 whitespace-normal break-normal">
                  {explained.text ?? (explained.error ? <span className="text-red-700">{explained.error}</span> : "Kojy is reading it…")}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!text) return; send.mutate({ id: project.id, text }); setText(""); }}>
        <input className={`${input} font-mono`} aria-label="Type into the bot's console" placeholder={project.status === "running" ? "Type into the bot's console and press Enter" : "The bot isn't running"}
          value={text} onChange={(e) => setText(e.target.value)} disabled={project.status !== "running"} maxLength={2000} />
        <button className={ghostBtn} type="button" onClick={() => setLines([])}>Clear</button>
      </form>
      {send.isError && <p className="text-xs text-red-700">{send.error.message}</p>}
    </div>
  );
}

// ── secrets ──────────────────────────────────────────────────────────────────

/** Step 27: tokens written in the code, each with a one-click Move to Secrets. */
function CodeTokens({ projectId, onMoved }: { projectId: string; onMoved: () => void }) {
  const tokens = trpc.projects.codeTokens.useQuery({ id: projectId });
  const utils = trpc.useUtils();
  const move = trpc.projects.moveTokenToSecret.useMutation({ onSuccess: () => { void utils.projects.codeTokens.invalidate({ id: projectId }); onMoved(); } });
  if (!tokens.data?.length) return null;
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
      <p className="text-sm font-medium text-amber-900">Written in the code, where anyone who sees it can use it:</p>
      {tokens.data.map((t) => (
        <div key={`${t.file}:${t.line}`} className="flex items-center gap-2 text-xs">
          <span className="text-ink-2 flex-1 min-w-0 truncate">{t.label} in <span className="font-mono">{t.file}:{t.line}</span> (<span className="font-mono">{t.preview}</span>)</span>
          <button className="shrink-0 h-7 px-2.5 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-50" disabled={move.isPending}
            onClick={() => move.mutate({ id: projectId, path: t.file, line: t.line })}>Move to Secrets as {t.name}</button>
        </div>
      ))}
      {move.error && <p className="text-xs text-red-700">{move.error.message}</p>}
      {move.data && <p className="text-xs text-emerald-700">Saved as {move.data.name}; the code now reads it from Secrets.</p>}
    </div>
  );
}

export function SecretsTab({ project }: { project: Project }) {
  const utils = trpc.useUtils();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [changed, setChanged] = useState(false);
  const refresh = () => void utils.projects.get.invalidate({ id: project.id });
  const restart = trpc.projects.restart.useMutation({ onSuccess: () => { setChanged(false); refresh(); } });
  const running = project.desiredState === "running";
  const [thenRestart, setThenRestart] = useState(false);
  const set = trpc.projects.setSecret.useMutation({
    onSuccess: () => {
      setKey(""); setValue(""); refresh();
      // The running bot only reads its secrets when it starts.
      if (thenRestart && running) restart.mutate({ id: project.id }); else setChanged(true);
    },
  });
  const del = trpc.projects.deleteSecret.useMutation({ onSuccess: () => { refresh(); setChanged(true); } });
  const missing = ["HIGHRISE_ROOM_ID", "HIGHRISE_BOT_TOKEN"].filter((k) => !project.secrets.some((s) => s.key === k));

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-xl space-y-5">
        <p className="text-sm text-ink-3">
          Secrets reach your bot as environment variables (<span className="font-mono">os.environ["NAME"]</span>), like Replit Secrets.
          They're stored encrypted and never shown again. Restart the bot after changing them.
        </p>
        <CodeTokens projectId={project.id} onMoved={() => { refresh(); setChanged(true); }} />
        {missing.length > 0 && (
          <p className="text-xs text-amber-700">Needed to connect: {missing.map((k) => <button key={k} className="font-mono underline mr-2" onClick={() => setKey(k)}>{k}</button>)}</p>
        )}
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); set.mutate({ id: project.id, key: key.trim(), value }); }}>
          <input className={`${input} font-mono`} placeholder="NAME (e.g. GROQ_API_KEY)" aria-label="Secret name" value={key} onChange={(e) => setKey(e.target.value)} maxLength={100} />
          <input className={`${input} font-mono`} type="password" placeholder="value" aria-label="Secret value" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
          {set.isError && <p className="text-xs text-red-700">{set.error.message}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={primaryBtn} disabled={!key.trim() || set.isPending} onClick={() => setThenRestart(false)}>{set.isPending && !thenRestart ? "Saving…" : "Save secret"}</button>
            {running && (
              <button className={ghostBtn} disabled={!key.trim() || set.isPending || restart.isPending} onClick={() => setThenRestart(true)}>
                {(set.isPending && thenRestart) || restart.isPending ? "Saving…" : "Save & restart bot"}
              </button>
            )}
          </div>
        </form>
        {changed && running && (
          <div className="flex items-center gap-3 text-xs text-amber-700 border border-amber-400/20 rounded-lg px-3 py-2">
            <span className="flex-1">The running bot still uses the old secrets until it restarts.</span>
            <button className={`${ghostBtn} text-xs`} disabled={restart.isPending} onClick={() => restart.mutate({ id: project.id })}>{restart.isPending ? "Restarting…" : "Restart now"}</button>
          </div>
        )}
        {restart.isError && <p className="text-xs text-red-700">{restart.error.message}</p>}
        <ul className="divide-y divide-line border border-line rounded-lg">
          {project.secrets.length === 0 && <li className="p-3 text-sm text-ink-3">No secrets yet.</li>}
          {project.secrets.map((s) => (
            <li key={s.key} className="p-3 flex items-center gap-3">
              <span className="font-mono text-sm text-ink flex-1 truncate">{s.key}</span>
              <span className="text-ink-3 text-xs">••••••</span>
              <button className="text-xs text-ink-3 hover:text-ink" onClick={() => setKey(s.key)}>Replace</button>
              <button className="text-xs text-red-700 hover:text-red-700" disabled={del.isPending}
                onClick={() => { if (window.confirm(`Delete ${s.key}?`)) del.mutate({ id: project.id, key: s.key }); }}>Delete</button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ── saved tests ──────────────────────────────────────────────────────────────

/** Fake-room tests Kojy keeps for this bot and runs again after changes. */
function SavedTests({ projectId }: { projectId: string }) {
  const utils = trpc.useUtils();
  const tests = trpc.projects.roomTests.useQuery({ id: projectId }, { refetchInterval: 15_000 });
  const del = trpc.projects.deleteRoomTest.useMutation({ onSuccess: () => void utils.projects.roomTests.invalidate({ id: projectId }) });
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-ink">Saved tests</h2>
      <p className="text-xs text-ink-3">When a feature works, Kojy saves a short test for it and runs them all again after every change, so features that worked keep working. Ask Kojy to “save a test for …” or “run the saved tests”.</p>
      {tests.data?.length === 0 && <p className="text-xs text-ink-3">No saved tests yet.</p>}
      <ul className="divide-y divide-line border border-line rounded-lg empty:hidden">
        {tests.data?.map((t) => (
          <li key={t.id} className="p-3 flex items-start gap-3 text-sm">
            <span className={t.lastResult === "passed" ? "text-co-ink" : t.lastResult === "failed" ? "text-red-700" : "text-ink-3"} title={t.lastResult ?? "not run yet"}>
              {t.lastResult === "passed" ? "✓" : t.lastResult === "failed" ? "✗" : "•"}
            </span>
            <span className="flex-1 min-w-0">
              <span className="text-ink">{t.name}</span>
              <span className="block text-[11px] text-ink-3 truncate">
                {t.events} event{t.events === 1 ? "" : "s"}{t.expect.length ? ` · expects “${t.expect.join("”, “")}”` : ""}{t.moderator ? "" : " · without moderator rights"}
                {t.lastRunAt ? ` · last run ${new Date(t.lastRunAt).toLocaleString()}` : ""}
              </span>
            </span>
            <button className="text-xs text-red-700 hover:text-red-700" disabled={del.isPending}
              onClick={() => { if (window.confirm(`Delete the test “${t.name}”?`)) del.mutate({ id: projectId, testId: t.id }); }}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── settings: upload / entrypoint / download / delete ────────────────────────

function saveZip(filename: string, zipBase64: string) {
  const bytes = Uint8Array.from(atob(zipBase64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  URL.revokeObjectURL(url);
}

const sizeText = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * Step 10: every night KojyAI keeps a copy of the whole bot (code + data/ +
 * bot.db) for 14 nights. Download one, or put the bot back as it was.
 */
function BackupsSection({ project }: { project: Project }) {
  const utils = trpc.useUtils();
  const list = trpc.projects.backups.useQuery({ id: project.id });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const restore = trpc.projects.restoreBackup.useMutation({
    onSuccess: (r) => {
      setDone(!r.changed
        ? "Nothing to restore: the bot is already exactly as in that backup."
        : `Restored: ${r.changed} file${r.changed === 1 ? "" : "s"} changed back${r.databases.length ? `, including ${r.databases.join(", ")}` : ""}. Start the bot to use it.`
          + (r.undoId ? " The bot as it was just before is kept in the list below, so you can undo this." : ""));
      void utils.projects.backups.invalidate({ id: project.id });
      void utils.projects.listFiles.invalidate({ id: project.id });
      void utils.projects.get.invalidate({ id: project.id });
    },
    onError: (e) => setError(e.message),
  });
  const running = project.desiredState === "running" || ["running", "starting", "installing"].includes(project.status);
  const backups = list.data ?? [];
  const lastNight = backups.find((b) => b.kind === "nightly");
  const when = (b: { kind: string; at: number }) => (b.kind === "nightly"
    ? `as it was on ${new Date(b.at).toLocaleString()}`
    : `as it was just before the restore on ${new Date(b.at).toLocaleString()}`);

  const download = async (backupId?: string) => {
    setBusy(backupId ?? "now"); setError(null);
    try {
      const r = backupId
        ? await trpcClient.projects.downloadBackup.query({ id: project.id, backupId })
        : await trpcClient.projects.download.query({ id: project.id });
      saveZip(r.filename, r.zipBase64);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const askRestore = (b: { id: string; kind: string; at: number; databases: string[] }) => {
    setError(null); setDone(null);
    const data = b.databases.length ? b.databases.join(", ") : "its data/ folder and database files";
    if (!window.confirm(`Put ${project.name} back exactly ${when(b)}?\n\nIts code AND saved data (${data}) go back to that copy; anything newer is replaced. `
      + "The bot as it is now is kept as a backup first, so you can undo this.")) return;
    restore.mutate({ id: project.id, backupId: b.id });
  };

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium text-ink">Backups</h2>
      <p className="text-xs text-ink-3">
        Every night KojyAI saves a copy of this bot — its code and its saved data (the <span className="font-mono">data/</span> folder,
        <span className="font-mono"> bot.db</span> and other database files) — and keeps the last 14 nights.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={ghostBtn} type="button" disabled={busy === "now"} onClick={() => void download()}
          title="The bot as it is right now: code and saved data">{busy === "now" ? "Preparing…" : "Download a backup"}</button>
        <button className={ghostBtn} type="button" disabled={!lastNight || running || restore.isPending}
          onClick={() => lastNight && askRestore(lastNight)}>{restore.isPending ? "Restoring…" : "Restore this bot from last night"}</button>
      </div>
      {running && lastNight && <p className="text-xs text-ink-3">Stop the bot to restore it: its saved data can't be replaced while it runs.</p>}
      {list.isSuccess && !backups.length && <p className="text-xs text-ink-3">No nightly copy yet — the first one is made tonight (2am UTC).</p>}
      {list.isError && <p className="text-xs text-red-700">{list.error.message}</p>}
      {error && <p className="text-xs text-red-700">{error}</p>}
      {done && <p className="text-xs text-co-ink">{done}</p>}
      {backups.length > 0 && (
        <ul className="divide-y divide-line border border-line rounded-lg text-xs">
          {backups.map((b) => (
            <li key={b.id} className="flex items-center gap-2 px-3 py-2">
              <div className="flex-1 min-w-0">
                <p className="text-ink-2">{b.kind === "nightly" ? `Night of ${b.id}` : "Before a restore"} · {new Date(b.at).toLocaleString()}</p>
                <p className="text-ink-3 truncate">
                  {b.files} file{b.files === 1 ? "" : "s"} · {sizeText(b.size)}{b.databases.length ? ` · ${b.databases.join(", ")}` : ""}
                  {b.skipped.length ? ` · left out (too big): ${b.skipped.join(", ")}` : ""}
                  {b.unreadable.length ? ` · left out (private to the bot): ${b.unreadable.join(", ")}` : ""}
                </p>
              </div>
              <button className={`${ghostBtn} text-xs py-1`} type="button" disabled={busy === b.id} onClick={() => void download(b.id)}>
                {busy === b.id ? "…" : "Download"}
              </button>
              <button className={`${ghostBtn} text-xs py-1`} type="button" disabled={running || restore.isPending}
                title={running ? "Stop the bot first" : undefined} onClick={() => askRestore(b)}>Restore</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const isStartCommandText = (e: string | null) => /^\s*run:/i.test(e ?? "");

export function SettingsTab({ project }: { project: Project }) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [name, setName] = useState(project.name);
  const [entry, setEntry] = useState(project.entrypoint);
  const [pyVersion, setPyVersion] = useState<string>(project.pythonVersion ?? "");
  const [memory, setMemory] = useState(String(project.memoryLimitMb));
  // Kojy or a chat upload can change these; follow them unless the owner is typing.
  useEffect(() => { setEntry(project.entrypoint); }, [project.entrypoint]);
  useEffect(() => { setName(project.name); }, [project.name]);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const refresh = () => { void utils.projects.get.invalidate({ id: project.id }); void utils.projects.listFiles.invalidate({ id: project.id }); void utils.projects.list.invalidate(); };

  const update = trpc.projects.update.useMutation({ onSuccess: refresh });
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const uploadZip = async (f: File) => {
    setUploadMsg(null); setUploadErr(null); setUploadPct(0);
    try { upload.onSuccess(await uploadBotZip(project.id, f, setUploadPct)); }
    catch (e) { setUploadErr((e as Error).message); }
    finally { setUploadPct(null); }
  };
  const upload = {
    onSuccess: (r: Awaited<ReturnType<typeof uploadBotZip>>) => {
      if (r.entrypoint) setEntry(r.entrypoint);
      setUploadMsg(`Uploaded ${r.written} files.${r.keptData.length ? ` Kept your bot's existing data (${r.keptData.length} files).` : ""}${r.entrypoint ? ` Entrypoint: ${r.entrypoint}` : " Couldn't find the bot class — set the entrypoint below."}${r.tokens.length ? ` Careful: ${r.tokens.length} token${r.tokens.length === 1 ? " is" : "s are"} written in the code (${r.tokens.slice(0, 3).map((t) => `${t.file}:${t.line}`).join(", ")}). Move ${r.tokens.length === 1 ? "it" : "them"} to Secrets in the Secrets tab.` : ""}`);
      refresh();
    },
  };
  const detect = trpc.projects.detectEntrypoint.useQuery({ id: project.id }, { enabled: false });
  const remove = trpc.projects.delete.useMutation({ onSuccess: () => { void utils.projects.list.invalidate(); void utils.studio.bots.invalidate(); navigate("/projects"); } });

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-xl space-y-8">
        <SavedTests projectId={project.id} />
        <section className="space-y-2">
          <h2 className="text-sm font-medium text-ink">Upload code</h2>
          <p className="text-xs text-ink-3">
            A .zip of your bot (up to {MAX_ZIP_MB} MB). Files with the same name are replaced; the bot's <span className="font-mono">data/</span> folder
            and database files already here are always kept.
          </p>
          <input type="file" aria-label="Your bot's .zip" accept=".zip,application/zip" disabled={uploadPct !== null}
            className="text-sm text-ink-2 file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-ink/[0.06] file:text-ink"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const problem = zipProblem(f);
              if (problem) { setUploadMsg(null); setUploadErr(problem); return; }
              await uploadZip(f);
            }} />
          {uploadPct !== null && <p className="text-xs text-ink-3">{uploadPct < 1 ? `Uploading… ${Math.round(uploadPct * 100)}%` : "Unpacking…"}</p>}
          {uploadErr && <p className="text-xs text-red-700">{uploadErr}</p>}
          {uploadMsg && <p className="text-xs text-co-ink">{uploadMsg}</p>}
        </section>

        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); update.mutate({ id: project.id, name: name.trim(), entrypoint: entry.trim(), pythonVersion: (pyVersion || null) as "3.11" | "3.12" | "3.13" | null, ...(Number(memory) >= 128 ? { memoryLimitMb: Math.round(Number(memory)) } : {}) }); }}>
          <h2 className="text-sm font-medium text-ink">Settings</h2>
          <label className="block">
            <span className="text-xs text-ink-3">Name</span>
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={150} />
          </label>
          <label className="block">
            <span className="text-xs text-ink-3">What starts it — a Highrise bot: <span className="font-mono">module.path:ClassName</span> (what you'd pass to <span className="font-mono">python -m highrise</span>). Any other program (Discord, Telegram, a web server…): <span className="font-mono">run: python main.py</span></span>
            <div className="flex gap-2">
              <input className={`${input} font-mono`} value={entry} onChange={(e) => setEntry(e.target.value)} placeholder="highrise_bot.bot:MyBot" />
              <button type="button" className={ghostBtn}
                onClick={async () => { const r = await detect.refetch(); if (r.data?.entrypoint) setEntry(r.data.entrypoint); }}>Detect</button>
            </div>
          </label>
          {(isStartCommandText(entry) || pyVersion) && (
            <label className="block">
              <span className="text-xs text-ink-3">Python version (Highrise bots stay on 3.11). Changing it reinstalls the bot's packages at the next start.</span>
              <select className={input} value={pyVersion} onChange={(e) => setPyVersion(e.target.value)}>
                <option value="">The server's default</option>
                {["3.11", "3.12", "3.13"].map((v) => <option key={v} value={v}>Python {v}</option>)}
              </select>
            </label>
          )}
          <label className="block">
            <span className="text-xs text-ink-3">Memory limit (MB). Over it, the bot is stopped and started again; at 90% its console warns.</span>
            <input type="number" min={128} max={4096} step={64} className={input} value={memory} onChange={(e) => setMemory(e.target.value)} />
          </label>
          {detect.data && !detect.data.entrypoint && <p className="text-xs text-amber-700">No class based on BaseBot was found. For a program that isn't a Highrise bot, use a start command like <span className="font-mono">run: python main.py</span>.</p>}
          {update.isError && <p className="text-xs text-red-700">{update.error.message}</p>}
          {update.isSuccess && <p className="text-xs text-co-ink">Saved. Restart the bot to use a new entrypoint or Python version.</p>}
          <button className={primaryBtn} disabled={update.isPending || !name.trim()}>{update.isPending ? "Saving…" : "Save"}</button>
        </form>

        {isStartCommandText(project.entrypoint) && <WebAddressSection project={project} />}

        <JobsSection projectId={project.id} />

        <AlertsSection project={project} />

        <PublicPageSection project={project} />

        <VersionsSection projectId={project.id} />

        <HostSection project={project} />

        <BackupsSection project={project} />

        {isLauncherBot(project.entrypoint) && <CopiesSection project={project} />}

        <section className="space-y-2 border-t border-line pt-5">
          <h2 className="text-sm font-medium text-red-700">Delete bot completely</h2>
          <p className="text-xs text-ink-3">
            Stops the bot and removes everything about it for good: its code, saved data and database files, its nightly backups, secrets,
            chat with Kojy and what Kojy learned, undo points, logs, saved tests, problem history, room statistics and its radio station.
            On a bot host, the files KojyAI put on that server are removed too (the server itself stays yours).
            This can't be undone — download a backup first if you might want it back.
          </p>
          {remove.isError && <p className="text-xs text-red-700">{remove.error.message}</p>}
          <button className="px-3 py-1.5 border border-red-500/30 text-red-700 text-sm rounded-lg hover:bg-red-500/10 disabled:opacity-50"
            disabled={remove.isPending}
            onClick={() => {
              const typed = window.prompt(`This deletes ${project.name} and all its data for good. Type its name to confirm:`);
              if (typed === null) return;
              if (typed.trim() === project.name) remove.mutate({ id: project.id });
              else window.alert("The name didn't match, so nothing was deleted.");
            }}>
            {remove.isPending ? "Deleting…" : "Delete bot completely"}
          </button>
        </section>
      </div>
    </div>
  );
}
