/**
 * The test room (step 16): use a copy of the bot as yourself or as fake
 * users, without touching the real room or server. Highrise: chat, whisper,
 * join, leave, tip and emote as tester, amy, bob or a moderator. Discord:
 * pick a slash command and fill in its options, send messages, click the
 * bot's buttons and menus, fill in its forms. The runner runs it
 * (apps/runner/src/agent/testRoom.ts); this polls what happened.
 * OWNERSHIP: apps/web/src/features/projects
 */

import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { trpc, trpcClient, type RouterOutputs } from "../../lib/trpc";

type Line = RouterOutputs["projects"]["testRoomLines"]["lines"][number];
type Command = RouterOutputs["projects"]["commands"]["commands"][number];
type Event = Record<string, unknown>;

const HIGHRISE_USERS = ["tester", "amy", "bob", "mod"];
const DISCORD_USERS = ["tester", "amy", "bob"];
const EMOTES = ["emote-wave", "dance-macarena", "emote-laughing", "emote-kiss"];

export function TestRoomTab({ projectId }: { projectId: string }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [session, setSession] = useState<string | undefined>(undefined);
  const after = lines.at(-1)?.i ?? 0;
  const q = trpc.projects.testRoomLines.useQuery({ id: projectId, after, ...(session ? { session } : {}) }, { refetchInterval: (query) => (query.state.data?.state.running ? 1000 : 4000) });
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [user, setUser] = useState("tester");
  const state = q.data?.state ?? { running: false };
  const running = state.running === true;
  const platform = (state.platform as string | undefined) ?? null;

  useEffect(() => {
    const d = q.data;
    if (!d) return;
    // Another session than the one shown (a new start, a replay): the answer has all of its lines.
    if (d.reset) {
      setSession(typeof d.state.session === "string" ? d.state.session : undefined);
      setLines(d.lines);
      return;
    }
    if (d.lines.length) setLines((old) => [...old, ...d.lines.filter((l) => l.s === session && l.i > (old.at(-1)?.i ?? 0))].slice(-1500));
  }, [q.data]);

  const act = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what); setProblem(null);
    try { await f(); void q.refetch(); } catch (err) { setProblem((err as Error).message); } finally { setBusy(null); }
  };
  const send = (event: Event) => act("send", () => trpcClient.projects.testRoomSend.mutate({ id: projectId, event: { user, ...event } }));
  const askKojy = (text: string) => act("kojy", () => trpcClient.projects.chatSend.mutate({ id: projectId, text: `In the test room this went wrong:\n${text}\n\nFind why and fix it, then test it the same way.` }));

  return (
    <div className="h-full flex flex-col min-h-0 text-sm">
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
        <span className={clsx("w-2 h-2 rounded-full", running ? "bg-emerald-500" : "bg-ink-3/40")} />
        <span className="text-ink-2">{running ? `Test room running${platform ? ` (${platform === "discord" ? "fake Discord" : platform === "telegram" ? "fake Telegram" : "fake Highrise room"})` : ""}` : "Test room stopped"}</span>
        <div className="ml-auto flex gap-2">
          {!running && <button className="px-3 py-1.5 rounded-lg bg-co text-white disabled:opacity-50" disabled={!!busy} onClick={() => { void act("start", () => trpcClient.projects.testRoomStart.mutate({ id: projectId })); }}>{busy === "start" ? "Starting…" : "Start test room"}</button>}
          {Number(state.steps ?? 0) > 0 && <button className="px-3 py-1.5 rounded-lg border border-line-strong disabled:opacity-50" disabled={!!busy} title="Start again on the code as it is now and do the same steps" onClick={() => { void act("replay", () => trpcClient.projects.testRoomReplay.mutate({ id: projectId })); }}>Replay</button>}
          {running && platform === "highrise" && Number(state.steps ?? 0) > 0 && (
            <button className="px-3 py-1.5 rounded-lg border border-line-strong disabled:opacity-50" disabled={!!busy} onClick={() => {
              const name = window.prompt("Name for this test (Kojy runs it again after every change):");
              if (name?.trim()) void act("save", () => trpcClient.projects.testRoomSave.mutate({ id: projectId, name: name.trim() }));
            }}>Save as test</button>
          )}
          {running && <button className="px-3 py-1.5 rounded-lg border border-line-strong disabled:opacity-50" disabled={!!busy} onClick={() => void act("stop", () => trpcClient.projects.testRoomStop.mutate({ id: projectId }))}>Stop</button>}
        </div>
      </div>
      {problem && <p className="px-3 py-2 text-red-700" role="alert">{problem}</p>}
      {running && platform === "highrise" && <People people={(state.people as string[] | undefined) ?? []} />}
      <Timeline lines={lines} platform={platform} onClick={(e) => void send(e)} onAskKojy={(t) => void askKojy(t)} running={running} />
      {running && (
        <div className="border-t border-line p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-ink-3">Act as</span>
            {(platform === "discord" || platform === "telegram" ? DISCORD_USERS : HIGHRISE_USERS).map((u) => (
              <button key={u} onClick={() => setUser(u)} aria-pressed={user === u}
                className={clsx("px-2 py-0.5 rounded-full border", user === u ? "border-co bg-co/10 text-co-ink" : "border-line-strong text-ink-2")}>{u}</button>
            ))}
          </div>
          {platform === "discord" ? <DiscordControls projectId={projectId} onSend={(e) => void send(e)} />
            : platform === "telegram" ? <TelegramControls onSend={(e) => void send(e)} />
            : <HighriseControls onSend={(e) => void send(e)} />}
        </div>
      )}
    </div>
  );
}

function People({ people }: { people: string[] }) {
  return (
    <div className="px-3 py-2 border-b border-line flex items-center gap-2 text-xs text-ink-3" aria-label="Who is in the room">
      <span>In the room:</span>
      <span className="px-2 py-0.5 rounded-full bg-co/10 text-co-ink">🤖 bot</span>
      {people.map((p) => <span key={p} className="px-2 py-0.5 rounded-full bg-ink/[0.05] text-ink-2">{p}</span>)}
    </div>
  );
}

function HighriseControls({ onSend }: { onSend: (e: Event) => void }) {
  const [text, setText] = useState("");
  const [whisper, setWhisper] = useState(false);
  const submit = () => { if (text.trim()) { onSend({ type: whisper ? "whisper" : "chat", message: text.trim() }); setText(""); } };
  return (
    <>
      <div className="flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} aria-label="Say in the test room"
          placeholder={whisper ? "Whisper to the bot…" : "Say something, e.g. !balance"} className="flex-1 px-3 py-2 rounded-lg border border-line-strong bg-transparent" />
        <label className="flex items-center gap-1 text-xs text-ink-2"><input type="checkbox" checked={whisper} onChange={(e) => setWhisper(e.target.checked)} /> whisper</label>
        <button onClick={submit} className="px-3 py-2 rounded-lg bg-co text-white">Send</button>
      </div>
      <div className="flex flex-wrap gap-1.5 text-xs">
        <button className="px-2.5 py-1 rounded-lg border border-line-strong" onClick={() => onSend({ type: "join" })}>Join</button>
        <button className="px-2.5 py-1 rounded-lg border border-line-strong" onClick={() => onSend({ type: "leave" })}>Leave</button>
        <button className="px-2.5 py-1 rounded-lg border border-line-strong" onClick={() => onSend({ type: "tip", amount: 10 })}>Tip 10g</button>
        {EMOTES.map((e) => <button key={e} className="px-2.5 py-1 rounded-lg border border-line-strong" onClick={() => onSend({ type: "emote", emote: e })}>{e.replace(/^(emote|dance)-/, "")}</button>)}
      </div>
    </>
  );
}

/** Step 33: the fake Telegram's test group — a command or message, optionally as a reply to someone. */
function TelegramControls({ onSend }: { onSend: (e: Event) => void }) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const go = () => {
    const t = text.trim();
    if (!t) return;
    onSend({ ...(t.startsWith("/") ? { command: t } : { message: t }), ...(replyTo ? { reply_to: replyTo } : {}) });
    setText("");
  };
  return (
    <div className="flex flex-wrap gap-2">
      <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Send in the test group"
        onKeyDown={(e) => { if (e.key === "Enter") go(); }}
        placeholder="A command like /start, or a message" className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-line-strong bg-transparent" />
      <select value={replyTo} onChange={(e) => setReplyTo(e.target.value)} aria-label="Reply to" className="px-2 py-2 rounded-lg border border-line-strong bg-transparent text-sm">
        <option value="">Not a reply</option>
        {["amy", "bob"].map((u) => <option key={u} value={u}>Replying to {u}</option>)}
      </select>
      <button onClick={go} disabled={!text.trim()} className="px-3 py-2 rounded-lg bg-co text-white disabled:opacity-50">Send</button>
    </div>
  );
}

function DiscordControls({ projectId, onSend }: { projectId: string; onSend: (e: Event) => void }) {
  const commands = trpc.projects.commands.useQuery({ id: projectId }, { staleTime: 60_000 });
  const slash = useMemo(() => (commands.data?.commands ?? []).filter((c) => c.kind === "slash" || c.kind === "hybrid"), [commands.data]);
  const [picked, setPicked] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [text, setText] = useState("");
  const cmd: Command | undefined = slash.find((c) => c.name === picked);
  const run = () => {
    if (!cmd) return;
    const filled = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== ""));
    onSend({ slash: cmd.name, args: filled });
  };
  return (
    <>
      <div className="flex flex-wrap gap-2 items-end">
        <select value={picked} onChange={(e) => { setPicked(e.target.value); setArgs({}); }} aria-label="Slash command" className="px-2 py-2 rounded-lg border border-line-strong bg-transparent">
          <option value="">{commands.isLoading ? "Reading the commands…" : "Pick a slash command"}</option>
          {slash.map((c) => <option key={c.name} value={c.name}>/{c.name}</option>)}
        </select>
        {cmd?.options.map((o) => (
          <label key={o.name} className="text-xs text-ink-2 flex flex-col">
            {o.name}{o.required ? " *" : ""}
            {o.choices?.length ? (
              <select value={args[o.name] ?? ""} onChange={(e) => setArgs({ ...args, [o.name]: e.target.value })} className="px-2 py-1.5 rounded-lg border border-line-strong bg-transparent text-sm">
                <option value="" />
                {o.choices.map((ch, i) => <option key={ch} value={o.values?.[i] ?? ch}>{ch}</option>)}
              </select>
            ) : (
              <input value={args[o.name] ?? ""} onChange={(e) => setArgs({ ...args, [o.name]: e.target.value })} placeholder={o.type} className="px-2 py-1.5 rounded-lg border border-line-strong bg-transparent text-sm w-32" />
            )}
          </label>
        ))}
        <button onClick={run} disabled={!cmd} className="px-3 py-2 rounded-lg bg-co text-white disabled:opacity-50">Run</button>
      </div>
      <div className="flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Send a message in the test server"
          onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) { onSend({ message: text.trim() }); setText(""); } }}
          placeholder="Or type a message, e.g. !help" className="flex-1 px-3 py-2 rounded-lg border border-line-strong bg-transparent" />
      </div>
    </>
  );
}

function Timeline({ lines, platform, onClick, onAskKojy, running }: {
  lines: Line[]; platform: string | null; onClick: (e: Event) => void; onAskKojy: (text: string) => void; running: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [lines.length]);
  // Python errors arrive one line at a time: a traceback is shown as one block.
  const groups = useMemo(() => {
    const out: Array<{ key: number; line: Line; extra: string[] }> = [];
    for (const l of lines) {
      const last = out.at(-1);
      if (l.kind === "error" && last?.line.kind === "error" && l.t - last.line.t < 2000) last.extra.push(l.text);
      else out.push({ key: l.i, line: l, extra: [] });
    }
    return out;
  }, [lines]);
  return (
    <div className="flex-1 min-h-0 overflow-auto p-3 space-y-1.5" role="log" aria-label="Test room">
      {!lines.length && <p className="text-ink-3">Start the test room to try the bot yourself: a copy runs in a fake {platform === "discord" ? "Discord server" : platform === "telegram" ? "Telegram group" : "room"}, so nothing real changes.</p>}
      {groups.map(({ key, line, extra }) => {
        if (line.kind === "discord") return <DiscordLine key={key} e={line.data ?? {}} onClick={onClick} onAskKojy={onAskKojy} running={running} />;
        if (line.kind === "error") {
          const text = [line.text, ...extra].join("\n");
          return (
            <div key={key} className="border border-red-400/30 bg-red-400/5 rounded-lg p-2">
              <pre className="text-xs text-red-700 whitespace-pre-wrap font-mono">{text}</pre>
              <button className="mt-1 text-xs text-co-ink hover:underline" onClick={() => onAskKojy(text)}>Ask Kojy</button>
            </div>
          );
        }
        if (line.kind === "event") return <p key={key} className="text-ink-3 text-xs">{line.text}</p>;
        if (line.kind === "action") return <p key={key} className="text-ink"><span className="text-co-ink">🤖</span> {line.text}</p>;
        if (line.kind === "system") return <p key={key} className="text-ink-3 text-xs italic">{line.text}</p>;
        return <p key={key} className="text-ink-3 font-mono text-[11px]">{line.text}</p>;
      })}
      <div ref={end} />
    </div>
  );
}

type DiscordEvent = { kind?: string; step?: number; where?: string; content?: string; embeds?: string[]; buttons?: string[]; menus?: Array<{ name: string; options: Array<{ label: string; value: string }> }>; fields?: string[]; error?: string; note?: string; ephemeral?: boolean; slash?: string[] };

function DiscordLine({ e: raw, onClick, onAskKojy, running }: { e: Record<string, unknown>; onClick: (e: Event) => void; onAskKojy: (t: string) => void; running: boolean }) {
  const e = raw as DiscordEvent;
  const [form, setForm] = useState<Record<string, string>>({});
  if (e.kind === "ready") return <p className="text-ink-3 text-xs italic">The bot is ready in the fake server{e.slash?.length ? ` (${e.slash.length} slash commands)` : ""}.</p>;
  if (e.kind === "step_done" || e.kind === "done") return null;
  if (e.kind === "note") return <p className="text-amber-700 text-xs">note: {e.note}</p>;
  if (e.kind === "action") return <p className="text-ink text-xs">🤖 did: {e.content}</p>;
  if (e.kind === "error" || e.kind === "cog_failed") {
    return (
      <div className="border border-red-400/30 bg-red-400/5 rounded-lg p-2">
        <pre className="text-xs text-red-700 whitespace-pre-wrap font-mono">{e.error}</pre>
        <button className="mt-1 text-xs text-co-ink hover:underline" onClick={() => onAskKojy(e.error ?? "")}>Ask Kojy</button>
      </div>
    );
  }
  if (e.kind !== "sent") return null;
  if (e.where === "modal") {
    return (
      <div className="border border-line rounded-lg p-2 space-y-1.5 max-w-md">
        <p className="text-xs text-ink-2">📝 {e.content?.replace(/ \(fields:.*$/, "")}</p>
        {(e.fields ?? []).map((f) => <input key={f} aria-label={f} placeholder={f} value={form[f] ?? ""} onChange={(x) => setForm({ ...form, [f]: x.target.value })} className="w-full px-2 py-1 rounded border border-line-strong bg-transparent text-sm" />)}
        <button disabled={!running} className="px-2.5 py-1 rounded-lg bg-co text-white text-xs disabled:opacity-50" onClick={() => onClick({ modal: form })}>Submit</button>
      </div>
    );
  }
  const menuNames = new Set((e.menus ?? []).map((m) => m.name));
  return (
    <div className="border border-line rounded-lg p-2 max-w-xl space-y-1.5">
      <p className="text-[11px] text-ink-3">🤖 {e.where === "reply" ? "replied" : e.where === "followup" ? "followed up" : e.where === "edit" ? "edited" : e.where === "dm" ? "sent a DM" : "sent"}{e.ephemeral ? " (only you see it)" : ""}</p>
      {e.content && <p className="text-ink whitespace-pre-wrap">{e.content}</p>}
      {(e.embeds ?? []).map((x, i) => <div key={i} className="border-l-4 border-co/50 pl-2 text-ink-2 whitespace-pre-wrap">{x}</div>)}
      {(e.buttons ?? []).filter((b) => !menuNames.has(b)).length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {(e.buttons ?? []).filter((b) => !menuNames.has(b)).map((b) => (
            <button key={b} disabled={!running} onClick={() => onClick({ click: b })} className="px-2.5 py-1 rounded bg-ink/[0.07] hover:bg-ink/[0.12] text-xs disabled:opacity-50">{b}</button>
          ))}
        </div>
      )}
      {(e.menus ?? []).map((m) => (
        <select key={m.name} disabled={!running} aria-label={m.name} defaultValue="" onChange={(x) => x.target.value && onClick({ click: m.name, value: x.target.value })} className="px-2 py-1 rounded border border-line-strong bg-transparent text-xs">
          <option value="">{m.name}</option>
          {m.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ))}
    </div>
  );
}
