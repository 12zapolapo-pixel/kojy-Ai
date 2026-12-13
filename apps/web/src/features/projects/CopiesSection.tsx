/**
 * Step 30: one bot in many rooms — copy this bot to another room (its own
 * room id and bot token, the same code and other secrets), see its copies,
 * and send this code to all of them at once.
 * OWNERSHIP: apps/web/src/features/projects
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { trpc } from "../../lib/trpc";

const input = "w-full bg-ink/[0.03] border border-line rounded-lg px-3 py-2 text-sm text-ink focus:outline-none focus:border-co/40";
const btn = "px-3 py-1.5 border border-line-strong text-ink text-sm rounded-lg hover:border-[#B4BACB] disabled:opacity-50";

export function CopiesSection({ project }: { project: { id: string; name: string } }) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const copies = trpc.projects.copies.useQuery({ id: project.id });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(`${project.name} 2`);
  const [roomId, setRoomId] = useState("");
  const [token, setToken] = useState("");
  const copy = trpc.projects.copyToRoom.useMutation({
    onSuccess: (r) => { void utils.projects.copies.invalidate(); void utils.studio.bots.invalidate(); setOpen(false); setToken(""); navigate(`/studio/p/${r.id}`); },
  });
  const send = trpc.projects.sendToCopies.useMutation({ onSuccess: () => void utils.projects.copies.invalidate() });
  const others = (copies.data ?? []).filter((c) => !c.me);

  return (
    <section className="space-y-2 border-t border-line pt-5">
      <h2 className="text-sm font-medium text-ink">Copies in other rooms</h2>
      <p className="text-xs text-ink-3">Run the same bot in another room. Each copy has its own room, bot token and saved data; the code and other secrets are copied.</p>
      {others.length > 0 && (
        <>
          <ul className="text-sm space-y-1">
            {others.map((c) => (
              <li key={c.id} className="flex items-center gap-2">
                <button className="text-co-ink hover:underline" onClick={() => navigate(`/studio/p/${c.id}`)}>{c.name}</button>
                <span className="text-xs text-ink-3">{c.original ? "original · " : ""}{c.roomName ?? "room not seen yet"} · {c.status}</span>
              </li>
            ))}
          </ul>
          <button className={btn} disabled={send.isPending}
            onClick={() => { if (window.confirm(`Send ${project.name}'s code to ${others.length} other cop${others.length === 1 ? "y" : "ies"}? Their data and secrets stay; running ones restart. Each keeps an undo point.`)) send.mutate({ id: project.id }); }}>
            {send.isPending ? "Sending…" : `Send this code to all copies (${others.length})`}
          </button>
          {send.data && <p className="text-xs text-co-ink">Sent to {send.data.sent}. Their report cards are being checked.</p>}
          {send.error && <p className="text-xs text-red-700">{send.error.message}</p>}
        </>
      )}
      {!open ? <button className={btn} onClick={() => setOpen(true)}>Copy to another room</button> : (
        <form className="space-y-2 max-w-md" onSubmit={(e) => { e.preventDefault(); copy.mutate({ id: project.id, name, roomId, botToken: token }); }}>
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name of the copy" maxLength={150} aria-label="Name of the copy" />
          <input className={`${input} font-mono`} value={roomId} onChange={(e) => setRoomId(e.target.value)} placeholder="The other room's id (HIGHRISE_ROOM_ID)" aria-label="Room id" />
          <input className={`${input} font-mono`} type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="A bot token for it (one bot account is in one room at a time)" aria-label="Bot token" autoComplete="off" />
          <div className="flex gap-2">
            <button className={btn} disabled={copy.isPending || !name.trim() || roomId.trim().length < 5 || token.trim().length < 10}>{copy.isPending ? "Copying…" : "Make the copy"}</button>
            <button type="button" className="text-sm text-ink-3" onClick={() => setOpen(false)}>Cancel</button>
          </div>
          {copy.error && <p className="text-xs text-red-700">{copy.error.message}</p>}
        </form>
      )}
    </section>
  );
}
