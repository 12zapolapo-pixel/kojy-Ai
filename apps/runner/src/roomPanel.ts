/**
 * Step 28: the website's live room panel for a running Highrise bot — the
 * live chat, who's in the room, saved spots, and commands (say, whisper,
 * emote, walk) the launcher carries out in the real room.
 * OWNERSHIP: apps/runner
 */
import type { RoomLine, RoomReply, Supervisor } from "./supervisor.js";

const OPS = new Set(["look", "say", "whisper", "emote", "walk"]);
const text = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");

/** Only the fields each command needs, checked here: the payload came from the website. */
export function roomCommandFrom(payload: Record<string, unknown>): Record<string, unknown> | string {
  const op = text(payload.op, 20);
  if (!OPS.has(op)) return "Unknown room command.";
  switch (op) {
    case "say": return text(payload.text, 500).trim() ? { op, text: text(payload.text, 500) } : "Write something to say.";
    case "whisper": return text(payload.user, 64) && text(payload.text, 500).trim() ? { op, user: text(payload.user, 64), text: text(payload.text, 500) } : "Pick someone and write something.";
    case "emote": return /^[\w-]{2,60}$/.test(text(payload.emote, 60)) ? { op, emote: text(payload.emote, 60), ...(text(payload.user, 64) ? { user: text(payload.user, 64) } : {}) } : "Not an emote id.";
    case "walk": return /^[\w-]{1,31}$/.test(text(payload.spot, 31)) ? { op, spot: text(payload.spot, 31) } : "Pick a spot.";
    default: return { op };
  }
}

export async function roomAction(supervisor: Pick<Supervisor, "roomCommand" | "roomFeed" | "isRunning">, uuid: string, payload: Record<string, unknown>): Promise<RoomReply & { feed: RoomLine[]; running: boolean }> {
  const running = supervisor.isRunning(uuid);
  const feed = supervisor.roomFeed(uuid).slice(-60);
  if (payload.op === "feed") return { ok: true, feed, running };
  const cmd = roomCommandFrom(payload);
  if (typeof cmd === "string") return { ok: false, msg: cmd, feed, running };
  const reply = await supervisor.roomCommand(uuid, cmd);
  return { ...reply, feed: supervisor.roomFeed(uuid).slice(-60), running };
}
