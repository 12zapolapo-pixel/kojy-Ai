/**
 * Chat threads with Kojy — shared by a bot's chat (projects router) and the
 * Studio chat (studio router). See project_messages.thread.
 * OWNERSHIP: apps/api/src/modules/projects
 */

import { and, desc, eq, gt, lt } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { getRedis } from "../../utils/redis.js";
import type { BotReport } from "@kojyai/shared/report";
import { z } from "zod";
import { signMediaLink } from "@kojyai/shared/crypto";

const { projectMessages } = schema;

export interface SecretCard { secrets: { name: string; description: string; alreadySet: boolean }[]; resolved: boolean; saved?: string[] }
/** "ui" cards: open a panel, or a button into a bot's chat. */
export interface UiCard { panel?: string; openBot?: { kind: "python" | "javascript"; id: string; name: string } }
/** "plan" cards: Kojy's plan before a bigger change, approved with a button. */
export interface PlanCard { title?: string; steps?: string[]; rejected?: boolean }
/** "todo" cards: Kojy's checklist for a long request (update_todo). */
export interface TodoCard { items?: { step: string; done?: boolean }[] }

/**
 * Step 21: screenshots and files sent with a message. Images (base64, already
 * shrunk by the browser) go to an AI that can see; text files are given to Kojy
 * as text. Kept in the message's data, never written into the bot's files.
 */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
const MAX_IMAGE_CHARS = 1_500_000; // ≈ 1.1 MB
const MAX_TEXT_CHARS = 60_000;
export const attachmentsInput = z.array(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), name: z.string().trim().min(1).max(200), mime: z.enum(IMAGE_TYPES), data: z.string().max(MAX_IMAGE_CHARS).regex(/^[A-Za-z0-9+/=]+$/, "Not an image") }),
  z.object({ kind: z.literal("text"), name: z.string().trim().min(1).max(200), data: z.string().max(MAX_TEXT_CHARS) }),
])).max(4).optional()
  .refine((a) => (a ?? []).filter((x) => x.kind === "image").length <= 3, "At most 3 images per message.");
export type Attachments = z.infer<typeof attachmentsInput>;

/** Adds the owner's message (and what it carries) to a thread. */
export async function addOwnerMessage(db: any, thread: string, projectId: number, text: string, attachments: Attachments) {
  const content = text.trim() || (attachments?.length ? "(see the attached file)" : "");
  await db.insert(projectMessages).values({ thread, projectId, role: "user", kind: "text", content, data: attachments?.length ? { attachments } : null });
}

interface StoredMedia { path: string; kind: string; name: string; show?: boolean; caption?: string; width?: number; height?: number; seconds?: number }

/** Messages shown when a chat opens, and per "Load earlier messages". */
const PAGE = 120;

/**
 * New messages after `afterId` (polling), or — with `beforeId` — the page
 * of older messages before it. hasMore: there are older messages than these.
 */
export async function listThread(db: any, thread: string, afterId: number | undefined, beforeId?: number, projectUuid?: string) {
  type Row = typeof projectMessages.$inferSelect;
  const older = beforeId !== undefined;
  const limit = afterId && !older ? 200 : PAGE;
  const fetched: Row[] = await db.select().from(projectMessages)
    .where(and(eq(projectMessages.thread, thread), older ? lt(projectMessages.id, beforeId) : gt(projectMessages.id, afterId ?? 0)))
    .orderBy(desc(projectMessages.id)).limit(limit + 1);
  const hasMore = fetched.length > limit && (older || !afterId);
  const rows = fetched.slice(0, limit);
  return {
    hasMore,
    /** The oldest message in this page (pass it as beforeId for the page before). */
    firstId: rows[rows.length - 1]?.id ?? null,
    lastId: older ? afterId ?? 0 : rows[0]?.id ?? afterId ?? 0,
    messages: rows.reverse()
      // Assistant rows that only carry tool calls have nothing to show.
      .filter((r) => !(r.role === "assistant" && !r.content.trim()))
      .map((r) => {
        const d = (r.data ?? {}) as { summary?: string; ok?: boolean; card?: unknown; name?: string; diff?: string; ai?: { label?: unknown; handoff?: unknown }; attachments?: { kind: string; name: string }[]; media?: StoredMedia[] };
        return {
          id: r.id, role: r.role, kind: r.kind, createdAt: r.createdAt,
          content: r.role === "tool" ? r.content.slice(0, 3000) : r.content,
          summary: d.summary ?? null, ok: d.ok ?? null, tool: d.name ?? null,
          diff: typeof d.diff === "string" ? d.diff.slice(0, 6000) : null,
          /** Which AI wrote an answer, and a hand-off between AIs since the last answer. */
          ai: r.role === "assistant" && typeof d.ai?.label === "string" ? { label: d.ai.label, handoff: typeof d.ai.handoff === "string" ? d.ai.handoff : null } : null,
          /** What the owner attached (names only: the files themselves stay on the server). */
          attachments: Array.isArray(d.attachments) ? d.attachments.map((a) => ({ kind: a.kind, name: a.name })) : null,
          /** Pictures and videos Kojy made for the owner: signed links (valid a day; the poll makes new ones). */
          media: projectUuid && Array.isArray(d.media) ? d.media.filter((m) => m.show && /^(image|video)$/.test(m.kind)).slice(0, 6).map((m) => ({
            kind: m.kind, name: m.name, caption: m.caption ?? null, width: m.width ?? null, height: m.height ?? null, seconds: m.seconds ?? null,
            url: `/api/media/${projectUuid}?${signMediaLink(projectUuid, m.path)}`,
          })) : null,
          card: (d.card ?? null) as null | (SecretCard & UiCard & PlanCard & TodoCard & { report?: BotReport; reportId?: number }),
        };
      }),
  };
}

export async function addToThread(db: any, thread: string, projectId: number, role: string, kind: string, content: string) {
  await db.insert(projectMessages).values({ thread, projectId, role, kind, content });
}

/**
 * Message kind for "the owner changed the code themselves". Kept apart from
 * "event" because, unlike other app notes, it must neither start a new
 * request nor end the limits of an automatic run (see the runner's
 * automatedKind / requestIndex).
 */
export const OWNER_EDIT_KIND = "owner_edit";

/**
 * Tells Kojy the owner changed files outside the chat, so it re-reads them
 * instead of working from an old copy. A note identical to the newest message
 * isn't repeated (saving the same file five times is one note).
 */
export async function noteOwnerEdit(db: any, projectId: number, content: string) {
  const thread = `project:${projectId}`;
  const [last] = await db.select({ kind: projectMessages.kind, content: projectMessages.content }).from(projectMessages)
    .where(eq(projectMessages.thread, thread)).orderBy(desc(projectMessages.id)).limit(1);
  if (last && last.kind === OWNER_EDIT_KIND && last.content === content) return;
  await addToThread(db, thread, projectId, "user", OWNER_EDIT_KIND, content);
}

export async function agentProgress(key: string): Promise<string | null> {
  try { return (await getRedis()?.get(`agent_progress:${key}`)) ?? null; } catch { return null; }
}
