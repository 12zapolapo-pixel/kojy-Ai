/**
 * Step 28: the live room panel for a running Highrise bot — the live chat with
 * a Say as bot box, who's in the room (whisper, emote at), saved spots (walk
 * there), and the emote list with Copy ID.
 * OWNERSHIP: apps/web/src/features/projects
 */
import { useEffect, useState } from "react";
import clsx from "clsx";
import { EMOTE_CATALOG } from "@kojyai/shared/projects/emoteCatalog";
import { trpc } from "../../lib/trpc";

const field = "flex-1 min-w-0 bg-ink/[0.03] border border-line rounded-lg px-3 py-2 text-sm text-ink focus:outline-none focus:border-co/40";
const small = "h-7 px-2 rounded-md border border-line text-xs text-ink-2 hover:text-ink hover:border-line-strong disabled:opacity-40";
const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** Highrise bots started by KojyAI's launcher (module:Class), not start commands. */
export const isLauncherBot = (entrypoint: string | null | undefined) => !!entrypoint && !entrypoint.startsWith("run:") && entrypoint.includes(":");

export function RoomTab({ projectId, running }: { projectId: string; running: boolean }) {
  const feed = trpc.projects.room.useQuery({ id: projectId }, { refetchInterval: running ? 3000 : false, enabled: running });
  const look = trpc.projects.room.useQuery({ id: projectId, look: true }, { refetchInterval: running ? 20_000 : false, enabled: running, retry: false });
  const act = trpc.projects.roomAct.useMutation({ onSuccess: () => void feed.refetch() });
  const [say, setSay] = useState("");
  const [target, setTarget] = useState<{ id: string; n: string } | null>(null);
  const [emoteFilter, setEmoteFilter] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  if (!running) {
    return (
      <div className="h-full overflow-y-auto p-4 space-y-4 max-w-2xl">
        <p className="text-sm text-ink-3">Start the bot to see its room live: the chat, who's there, and a box to talk as the bot.</p>
        <RadioSection projectId={projectId} />
      </div>
    );
  }
  const lines = feed.data?.feed ?? [];
  const users = look.data?.users ?? [];
  const spots = Object.entries(look.data?.spots ?? {});
  const send = () => {
    if (!say.trim()) return;
    act.mutate(target ? { id: projectId, op: "whisper", user: target.id, text: say } : { id: projectId, op: "say", text: say }, { onSuccess: () => setSay("") });
  };
  const emotes = EMOTE_CATALOG.filter(([id, name]) => !emoteFilter || `${id} ${name}`.toLowerCase().includes(emoteFilter.toLowerCase())).slice(0, 60);

  return (
    <div className="h-full overflow-y-auto p-4 grid gap-4 lg:grid-cols-[1fr_260px]">
      <section className="flex flex-col min-h-[360px] border border-line rounded-xl bg-white">
        <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">{look.data?.room ? `Live in ${look.data.room}` : "Live room chat"}</header>
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1 text-sm" aria-live="polite">
          {lines.length === 0 && <p className="text-ink-3 text-xs">Nothing said since the bot started. (Bots without an on_chat handler don't hear the chat.)</p>}
          {lines.map((l, i) => (
            <p key={i} className={clsx(l.kind !== "said" && "text-xs text-ink-3")}>
              <span className="text-[11px] text-ink-3 mr-1.5">{time(l.at)}</span>
              {l.kind === "said" ? <><b className={l.who ? "text-ink" : "text-co-ink"}>{l.who ?? "the bot"}:</b> {l.text}</>
                : l.kind === "tip" ? <>💰 {l.who} tipped {l.text}</> : <>{l.who} {l.kind === "join" ? "joined" : "left"}</>}
            </p>
          ))}
        </div>
        <form className="flex gap-2 p-2 border-t border-line" onSubmit={(e) => { e.preventDefault(); send(); }}>
          {target && <button type="button" className={small} title="Stop whispering" onClick={() => setTarget(null)}>🤫 {target.n} ✕</button>}
          <input className={field} value={say} onChange={(e) => setSay(e.target.value)} maxLength={500}
            placeholder={target ? `Whisper to ${target.n} as the bot` : "Say as bot"} aria-label="Say as bot" />
          <button className="h-9 px-4 rounded-lg bg-co text-white text-sm font-semibold disabled:opacity-50" disabled={act.isPending || !say.trim()}>Send</button>
        </form>
        {act.error && <p className="px-3 pb-2 text-xs text-red-700">{act.error.message}</p>}
      </section>

      <aside className="space-y-4">
        <RadioSection projectId={projectId} compact />
        <section className="border border-line rounded-xl bg-white">
          <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">In the room {look.data?.users ? `(${users.length})` : ""}</header>
          {look.error && <p className="p-3 text-xs text-ink-3">{look.error.message}</p>}
          <ul className="max-h-60 overflow-y-auto p-2 space-y-1">
            {users.map((u) => (
              <li key={u.id} className="flex items-center gap-1 text-sm">
                <span className="flex-1 truncate text-ink-2">{u.n}</span>
                <button className={small} title={`Whisper to ${u.n}`} onClick={() => setTarget(u)}>🤫</button>
                <button className={small} title={`Wave at ${u.n}`} disabled={act.isPending} onClick={() => act.mutate({ id: projectId, op: "emote", emote: "emote-wave", user: u.id })}>👋</button>
              </li>
            ))}
          </ul>
        </section>

        <section className="border border-line rounded-xl bg-white">
          <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">Spots</header>
          <div className="p-2 space-y-1">
            {spots.length === 0 && <p className="text-xs text-ink-3">Stand somewhere in the room and type <span className="font-mono">!spot stage</span> (as the room's owner) to save it here. Then ask Kojy for a <span className="font-mono">!stage</span> command.</p>}
            {spots.map(([name, p]) => (
              <div key={name} className="flex items-center gap-1 text-sm">
                <span className="flex-1 font-mono text-ink-2">{name}</span>
                <span className="text-[11px] text-ink-3">{p.x.toFixed(1)}, {p.y.toFixed(1)}, {p.z.toFixed(1)}</span>
                <button className={small} disabled={act.isPending} onClick={() => act.mutate({ id: projectId, op: "walk", spot: name })}>Walk bot here</button>
              </div>
            ))}
          </div>
        </section>

        <section className="border border-line rounded-xl bg-white">
          <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">Emotes</header>
          <div className="p-2 space-y-1">
            <input className={`${field} w-full`} placeholder="Find an emote" aria-label="Find an emote" value={emoteFilter} onChange={(e) => setEmoteFilter(e.target.value)} />
            <ul className="max-h-60 overflow-y-auto space-y-0.5">
              {emotes.map(([id, name]) => (
                <li key={id} className="flex items-center gap-1 text-xs">
                  <span className="flex-1 truncate text-ink-2" title={id}>{name}</span>
                  <button className={small} disabled={act.isPending} onClick={() => act.mutate({ id: projectId, op: "emote", emote: id, ...(target ? { user: target.id } : {}) })}>Do it</button>
                  <button className={small} onClick={() => { void navigator.clipboard.writeText(id); setCopied(id); }}>{copied === id ? "Copied" : "Copy ID"}</button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </aside>
    </div>
  );
}

interface Song { title: string; artist: string; requestedBy?: string | null }
interface RadioNow { playing: Song | null; queue: Song[]; listeners: number }

/** Step 29: the bot's KojyAI radio station — the link for the room, what's playing, the queue, and how to set it up. */
function RadioSection({ projectId, compact = false }: { projectId: string; compact?: boolean }) {
  const api = (import.meta.env.VITE_API_URL as string | undefined) ?? "/api";
  const base = /^https?:/.test(api) ? api : `${window.location.origin}${api}`;
  const link = `${base}/radio/${projectId}.pls`;
  const [now, setNow] = useState<RadioNow | null | "off">(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    const load = async () => {
      let v: RadioNow | "off" = "off";
      try { const r = await fetch(`${api}/radio/${projectId}/now`); if (r.ok) v = await r.json() as RadioNow; } catch { /* off */ }
      if (live) setNow(v);
    };
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => { live = false; clearInterval(t); };
  }, [api, projectId]);
  const song = (t: Song) => `${t.title} — ${t.artist}`;
  return (
    <section className="border border-line rounded-xl bg-white">
      <header className="px-3 py-2 border-b border-line text-sm font-semibold text-ink">📻 Radio</header>
      <div className="p-3 space-y-2 text-sm">
        <div className="flex gap-1">
          <input readOnly value={link} className={`${field} font-mono text-xs`} aria-label="Radio link for the room" onFocus={(e) => e.currentTarget.select()} />
          <button className={small} onClick={() => { void navigator.clipboard.writeText(link); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
        </div>
        {now === "off" ? (
          <p className="text-xs text-amber-700">The radio isn't set up yet: add <span className="font-mono">JAMENDO_CLIENT_ID</span> in Secrets (free at developer.jamendo.com).</p>
        ) : now ? (
          <>
            <p className="text-ink-2">{now.playing ? <>🎶 {song(now.playing)}{now.playing.requestedBy ? <span className="text-ink-3"> · asked by {now.playing.requestedBy}</span> : null}</> : "Nothing playing — it starts when someone listens."}</p>
            {now.queue.length > 0 && <ol className="text-xs text-ink-3 list-decimal pl-5">{now.queue.slice(0, compact ? 3 : 8).map((t, i) => <li key={i}>{song(t)}</li>)}</ol>}
            <p className="text-[11px] text-ink-3">{now.listeners} listening</p>
          </>
        ) : <p className="text-xs text-ink-3">Loading…</p>}
        {!compact && (
          <ol className="text-xs text-ink-2 list-decimal pl-5 space-y-0.5">
            <li>Add <span className="font-mono">JAMENDO_CLIENT_ID</span> in Secrets (once).</li>
            <li>In Highrise: room settings → Radio → paste the link above.</li>
            <li>Ask Kojy to “add !play and !np” (or start from the DJ / Radio starter) so people can pick songs.</li>
          </ol>
        )}
      </div>
    </section>
  );
}
