/**
 * Studio Router — the one-page Bot Studio: every bot in one list, and the
 * Studio chat with Kojy about all of them.
 * OWNERSHIP: apps/api/src/modules/studio
 *
 * A bot's own chat lives in projects.chat* (Python bots). The Studio chat is
 * thread "studio:<org id>"; the runner answers it when it gets "agent" on
 * project_control:studio-<org id>.
 */

import { countKojyMessage } from "../projects/fairUse.js";
import { z } from "zod";
import { and, desc, eq, ilike, inArray, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router, permittedProc } from "../../trpc.js";
import { schema } from "../../db/client.js";
import { resolveOrgId } from "../../utils/resolveOrgId.js";
import { getRedis, getRedisPublisher } from "../../utils/redis.js";
import { signBotControlMessage } from "@kojyai/shared/crypto";
import { listThread, addToThread, addOwnerMessage, attachmentsInput, agentProgress } from "../projects/chat.js";
import { roomState, type RoomState } from "../projects/room.js";
import { pickMemories, listFiles, readProjectFile } from "@kojyai/shared/projects";

const { botProjects, bots, projectMessages, agentMemories } = schema;
const studioKey = (orgId: number) => `studio-${orgId}`;

async function control(key: string, action: string) {
  const redis = getRedisPublisher();
  if (!redis) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "The bot runner can't be reached right now (Redis is down)." });
  await redis.publish(`project_control:${key}`, signBotControlMessage(key, action));
}

async function studioState(orgId: number): Promise<string> {
  try { return (await getRedis()?.get(`agent_state:${studioKey(orgId)}`)) ?? "idle"; } catch { return "idle"; }
}

async function loadJsBot(ctx: any, uuid: string) {
  const orgId = await resolveOrgId(ctx);
  const [bot] = await ctx.db.select({ id: bots.id, uuid: bots.uuid, orgId: bots.orgId }).from(bots)
    .where(and(eq(bots.uuid, uuid), eq(bots.orgId, orgId), isNull(bots.deletedAt))).limit(1);
  if (!bot) throw new TRPCError({ code: "NOT_FOUND", message: "Bot not found" });
  return bot as { id: number; uuid: string; orgId: number };
}

async function stateOf(key: string): Promise<string> {
  try { return (await getRedis()?.get(`agent_state:${key}`)) ?? "idle"; } catch { return "idle"; }
}

const jsId = z.object({ id: z.string().min(1).max(128) });

export const studioRouter = router({
  /** Every bot, Python and JavaScript, for the Studio's left column. */
  /**
   * Step 39: Ctrl+K searches everything: bot names, file names, what's in the
   * code (commands included: "!daily" finds the bot that answers it) and chats.
   */
  search: permittedProc("bots:read").input(z.object({ q: z.string().trim().min(2).max(100) })).query(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    const projects = await ctx.db.select({ id: botProjects.id, uuid: botProjects.uuid, name: botProjects.name }).from(botProjects).where(eq(botProjects.orgId, orgId)).limit(100);
    const q = input.q.toLowerCase();
    type Hit = { kind: "bot" | "file" | "code" | "chat"; bot: string; botName: string; label: string; detail: string; path?: string };
    const hits: Hit[] = [];
    for (const p of projects) if (p.name.toLowerCase().includes(q)) hits.push({ kind: "bot", bot: p.uuid, botName: p.name, label: p.name, detail: "Bot" });
    let budget = 4 * 1024 * 1024; // bytes of code read per search
    for (const p of projects) {
      let files: ReturnType<typeof listFiles> = [];
      try { files = listFiles(p.uuid); } catch { continue; }
      for (const f of files) {
        if (f.isDir || f.path.startsWith("node_modules/") || f.path.startsWith("data/")) continue;
        if (f.path.toLowerCase().includes(q)) hits.push({ kind: "file", bot: p.uuid, botName: p.name, label: f.path, detail: p.name, path: f.path });
        if (hits.length >= 60 || budget <= 0 || f.size > 256 * 1024 || !/\.(py|js|mjs|cjs|ts|json|txt|md|toml|ya?ml)$/.test(f.path)) continue;
        budget -= f.size;
        let text = "";
        try { text = readProjectFile(p.uuid, f.path).content; } catch { continue; }
        const lines = text.split("\n");
        const at = lines.findIndex((l) => l.toLowerCase().includes(q));
        if (at >= 0) hits.push({ kind: "code", bot: p.uuid, botName: p.name, label: `${f.path}:${at + 1}`, detail: lines[at]!.trim().slice(0, 120), path: f.path });
      }
    }
    if (projects.length) {
      const like = `%${input.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const chats = await ctx.db.select({ projectId: projectMessages.projectId, content: projectMessages.content }).from(projectMessages)
        .where(and(inArray(projectMessages.projectId, projects.map((p) => p.id)), ilike(projectMessages.content, like)))
        .orderBy(desc(projectMessages.id)).limit(10);
      for (const c of chats) {
        const p = projects.find((x) => x.id === c.projectId);
        if (!p) continue;
        const i = c.content.toLowerCase().indexOf(q);
        hits.push({ kind: "chat", bot: p.uuid, botName: p.name, label: `Chat: ${p.name}`, detail: c.content.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, " ") });
      }
    }
    return hits.slice(0, 40);
  }),

  bots: permittedProc("bots:read").query(async ({ ctx }) => {
    const orgId = await resolveOrgId(ctx);
    const [py, js] = await Promise.all([
      ctx.db.select({ uuid: botProjects.uuid, name: botProjects.name, status: botProjects.status, agentState: botProjects.agentState,
        desiredState: botProjects.desiredState, updatedAt: botProjects.updatedAt, entrypoint: botProjects.entrypoint,
        inRoom: botProjects.inRoom, presenceAt: botProjects.presenceAt, presenceNote: botProjects.presenceNote }).from(botProjects).where(eq(botProjects.orgId, orgId)),
      ctx.db.select({ uuid: bots.uuid, name: bots.name, status: bots.status, updatedAt: bots.updatedAt }).from(bots)
        .where(and(eq(bots.orgId, orgId), isNull(bots.deletedAt))),
    ]);
    const live = (s: string) => s === "running" || s === "online";
    return [
      ...py.map((p) => ({ kind: "python" as const, id: p.uuid, name: p.name, status: p.status, live: live(p.status), working: p.agentState === "working", updatedAt: p.updatedAt,
        room: roomState(p), roomNote: p.presenceNote })),
      ...js.map((b) => ({ kind: "javascript" as const, id: b.uuid, name: b.name, status: b.status, live: live(b.status), working: false, updatedAt: b.updatedAt,
        room: null as RoomState, roomNote: null as string | null })),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }),

  chatList: permittedProc("bots:read").input(z.object({ afterId: z.number().int().min(0).optional(), beforeId: z.number().int().min(1).optional() })).query(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    const agentState = await studioState(orgId);
    return {
      agentState, orgId,
      progress: agentState === "working" ? await agentProgress(studioKey(orgId)) : null,
      ...(await listThread(ctx.db, `studio:${orgId}`, input.afterId, input.beforeId)),
    };
  }),

  chatSend: permittedProc("bots:update").input(z.object({ text: z.string().trim().max(8000), attachments: attachmentsInput })
    .refine((i) => i.text || i.attachments?.length, "Write a message or attach a file.")).mutation(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    await countKojyMessage(ctx.user);
    await addOwnerMessage(ctx.db, `studio:${orgId}`, 0, input.text, input.attachments);
    await control(studioKey(orgId), "agent");
    return { success: true };
  }),

  chatStop: permittedProc("bots:update").mutation(async ({ ctx }) => {
    await control(studioKey(await resolveOrgId(ctx)), "agent_stop");
    return { success: true };
  }),

  // ── what Kojy knows (agent_memories) ──

  memories: permittedProc("bots:read").query(async ({ ctx }) => {
    const orgId = await resolveOrgId(ctx);
    const rows = await ctx.db.select({ id: agentMemories.id, content: agentMemories.content, projectId: agentMemories.projectId, source: agentMemories.source, pinned: agentMemories.pinned, createdAt: agentMemories.createdAt, bot: botProjects.name })
      .from(agentMemories).leftJoin(botProjects, eq(botProjects.id, agentMemories.projectId))
      .where(eq(agentMemories.orgId, orgId)).orderBy(desc(agentMemories.id)).limit(300);
    // Which notes Kojy reads in the Studio chat right now (bot chats add that bot's own notes).
    const read = new Set(pickMemories(rows, -1).map((r) => r.id));
    return rows.map((r) => ({
      id: r.id, content: r.content, bot: r.projectId ? (r.bot ?? "(deleted bot)") : null, createdAt: r.createdAt,
      source: r.source, pinned: r.pinned, read: r.projectId !== null || read.has(r.id),
    }));
  }),

  addMemory: permittedProc("bots:update").input(z.object({ content: z.string().trim().min(1).max(300) })).mutation(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    await ctx.db.insert(agentMemories).values({ orgId, projectId: null, content: input.content, source: "owner" });
    return { success: true };
  }),

  /** A pinned note is always read, however many others there are. */
  pinMemory: permittedProc("bots:update").input(z.object({ id: z.number().int(), pinned: z.boolean() })).mutation(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    await ctx.db.update(agentMemories).set({ pinned: input.pinned }).where(and(eq(agentMemories.id, input.id), eq(agentMemories.orgId, orgId)));
    return { success: true };
  }),

  deleteMemory: permittedProc("bots:update").input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const orgId = await resolveOrgId(ctx);
    await ctx.db.delete(agentMemories).where(and(eq(agentMemories.id, input.id), eq(agentMemories.orgId, orgId)));
    return { success: true };
  }),

  // ── a JavaScript bot's own chat (thread "bot:<id>", key "jsbot-<uuid>") ──

  jsChatList: permittedProc("bots:read").input(jsId.extend({ afterId: z.number().int().min(0).optional(), beforeId: z.number().int().min(1).optional() })).query(async ({ ctx, input }) => {
    const bot = await loadJsBot(ctx, input.id);
    const key = `jsbot-${bot.uuid}`;
    const agentState = await stateOf(key);
    return { agentState, orgId: bot.orgId, progress: agentState === "working" ? await agentProgress(key) : null, ...(await listThread(ctx.db, `bot:${bot.id}`, input.afterId, input.beforeId)) };
  }),

  jsChatSend: permittedProc("bots:update").input(jsId.extend({ text: z.string().trim().min(1).max(8000) })).mutation(async ({ ctx, input }) => {
    const bot = await loadJsBot(ctx, input.id);
    await addToThread(ctx.db, `bot:${bot.id}`, 0, "user", "text", input.text);
    await control(`jsbot-${bot.uuid}`, "agent");
    return { success: true };
  }),

  jsChatStop: permittedProc("bots:update").input(jsId).mutation(async ({ ctx, input }) => {
    const bot = await loadJsBot(ctx, input.id);
    await control(`jsbot-${bot.uuid}`, "agent_stop");
    return { success: true };
  }),

  jsChatClear: permittedProc("bots:update").input(jsId).mutation(async ({ ctx, input }) => {
    const bot = await loadJsBot(ctx, input.id);
    if (await stateOf(`jsbot-${bot.uuid}`) === "working") throw new TRPCError({ code: "CONFLICT", message: "Stop the AI first." });
    await ctx.db.delete(projectMessages).where(eq(projectMessages.thread, `bot:${bot.id}`));
    return { success: true };
  }),

  chatClear: permittedProc("bots:update").mutation(async ({ ctx }) => {
    const orgId = await resolveOrgId(ctx);
    if (await studioState(orgId) === "working") throw new TRPCError({ code: "CONFLICT", message: "Stop the AI first." });
    await ctx.db.delete(projectMessages).where(eq(projectMessages.thread, `studio:${orgId}`));
    return { success: true };
  }),
});
