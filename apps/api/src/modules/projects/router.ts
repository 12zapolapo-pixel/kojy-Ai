/**
 * Projects Router — hosted Python bots (upload, edit, secrets, run).
 * OWNERSHIP: apps/api/src/modules/projects
 *
 * The API owns the files (files.ts) and the database rows; the runner service
 * owns the processes. Start/stop/restart/console input are sent to the runner
 * as signed messages on `project_control:<uuid>`, and the runner writes the
 * status back to bot_projects and the console to PROJECTS_DIR/.logs.
 *
 * Org isolation: every query is scoped to the caller's org.
 */

import { z } from "zod";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { countKojyMessage, checkRunningBots } from "./fairUse.js";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { router, permittedProc, adminProc } from "../../trpc.js";
import { readAiUsage, AI_JOBS } from "./aiUsage.js";
import { schema } from "../../db/client.js";
import { resolveOrgId } from "../../utils/resolveOrgId.js";
import { getRedis, getRedisPublisher } from "../../utils/redis.js";
import { roomState, runnerAlive } from "./room.js";
import { checkRateLimit, RATE_LIMITS } from "@kojyai/security";
import { emitAuditLog } from "../../events/audit.js";
import { encryptApiKey, decryptApiKey, signBotControlMessage } from "@kojyai/shared/crypto";
import {
  ProjectFileError, MAX_UPLOAD_BYTES, extractZipFile, ensureProjectDir, removeProjectDir, listFiles, readProjectFile,
  writeProjectFile, deleteProjectPath, extractZip, detectEntrypoint, readLogs, searchLogs, allLogs, cleanRelPath, removeSnapshots, listSnapshots, restoreSnapshot, BOT_TEMPLATES,
  snapshotUnlessRecent, compareSnapshot, isPersistentData, applyImportFixes, codeFileMap, GIT_WATCH_KEY, copyCode, ROOM_SECRETS, findTokens, moveTokenOut,
  botArchive, listBotBackups, readBotBackup, restoreBotBackup, removeBotBackups,
} from "@kojyai/shared/projects";
import { stopRadio } from "../radio/routes.js";
import { listDatabases, describeDatabase, readTable } from "./data.js";
import { listThread, addToThread, addOwnerMessage, attachmentsInput, agentProgress, noteOwnerEdit } from "./chat.js";
import { hostError, loadHost } from "./hosts.js";
import { importRepo } from "./git.js";
import { emailReady } from "@kojyai/shared/email";
import { normalizeGitHubUrl, isSafeBranch, entrypointProblem, PYTHON_VERSIONS, isStartCommand as isStartCmd, botWebPath, botWebPort, botSiteDomain, botSiteUrl, hashWebPassword, webNameProblem, webNameOf, parseCron, nextRun, isTimeZone, alertText, deliverAlert, starterCommands, missingSecrets, publicSlugOf, PUBLIC_SLUG_RE, discordWebhookProblem, telegramProblem, timeZoneProblem, type AlertKind, type BotCommands, type BotReport } from "@kojyai/shared/projects";
import { askRunner, inspectBot, reportAfterUpload, testRoom } from "./runner.js";
import { discardUpload, uploadedZip } from "./uploads.js";
import { HostApiError, botHostProvider } from "@kojyai/shared/bothost";

/** Undo label for the owner's own edits; one snapshot per editing session of this length. */
const OWNER_EDIT_REASON = "Before your edits in the code editor";
const OWNER_EDIT_SNAPSHOT_GAP_MS = 10 * 60_000;

const { botProjects, projectSecrets, projectMessages, botHosts } = schema;

const MAX_PROJECTS_PER_ORG = 20;
/** Set by the runner itself — a secret with one of these names would break the bot's environment. */
const RESERVED_KEYS = /^(PATH|HOME|LANG|VIRTUAL_ENV|PYTHON\w*|LD_\w+|KOJY_\w+)$/;

const projectId = z.object({ id: z.string().uuid() });
const relPath = z.string().min(1).max(500);
// A Highrise bot class (module.path:ClassName) or a start command for any
// other program ("run: python main.py") — see @kojyai/shared/projects.
const entrypoint = z.string().trim().max(310)
  .superRefine((v, c) => { const problem = v === "" ? null : entrypointProblem(v); if (problem) c.addIssue({ code: "custom", message: problem }); });

type Ctx = Parameters<typeof resolveOrgId>[0] & { db: any; user?: { id: number } | null };

async function loadProject(ctx: Ctx, uuid: string) {
  const orgId = await resolveOrgId(ctx);
  const [project] = await ctx.db.select().from(botProjects)
    .where(and(eq(botProjects.uuid, uuid), eq(botProjects.orgId, orgId))).limit(1);
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project as typeof botProjects.$inferSelect;
}

/** What KojyAI put on the bot's host: the files it uploaded, plus the bot's data/ and database files. */
function hostFilesOf(project: { uuid: string; hostSync?: { files?: Record<string, string> } | null }): string[] {
  const out = new Set(Object.keys(project.hostSync?.files ?? {}));
  try {
    for (const f of listFiles(project.uuid)) {
      if (!isPersistentData(f.path)) continue;
      out.add(f.path === "data" || f.path.startsWith("data/") ? "data" : f.path);
    }
  } catch { /* no local copy */ }
  return [...out].filter((f) => f && !f.startsWith("/") && !f.split("/").includes("..")).slice(0, 2000);
}

async function control(uuid: string, action: string, payload?: Record<string, unknown>) {
  const redis = getRedisPublisher();
  if (!redis) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "The bot runner can't be reached right now (Redis is down)." });
  await redis.publish(`project_control:${uuid}`, signBotControlMessage(uuid, action, payload));
}

/** Security S4: a bot an administrator took down can't be started by its owner (or Kojy). */
function notTakenDown(project: { takenDownAt: Date | null; takenDownReason: string | null }): void {
  if (project.takenDownAt) throw new TRPCError({ code: "FORBIDDEN", message: `This bot was taken down by an administrator${project.takenDownReason ? `: ${project.takenDownReason}` : ""}. Contact support if you think this is a mistake.` });
}

/** A kept copy: "2026-12-11" (nightly) or "r<ms>" (made just before a restore). */
const backupId = z.string().regex(/^(\d{4}-\d{2}-\d{2}|r\d{10,16})$/);
const safeName = (name: string) => name.replace(/[^\w.-]+/g, "_") || "project";

/** Turns file errors into a 400 with the message, so the UI can show it. */
function files<T>(fn: () => T): T {
  try { return fn(); }
  catch (err) {
    if (err instanceof ProjectFileError) throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    throw err;
  }
}

async function filesAsync<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (err) {
    if (err instanceof ProjectFileError) throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    throw err;
  }
}

/**
 * SECURITY FIX (V-04): zip upload, download and snapshot restore each pack or
 * unpack up to 200 MB. The general 300/min API limit let a few accounts keep
 * the API busy; these get their own small per-user budget.
 */
async function zipThrottle(userId: number): Promise<void> {
  const limit = await checkRateLimit(getRedis(), String(userId), RATE_LIMITS.PROJECT_ZIP);
  if (!limit.allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `Too many uploads or downloads — try again in ${limit.retryAfter ?? 60}s.` });
  }
}

const publicProject = (p: typeof botProjects.$inferSelect) => ({
  id: p.uuid, name: p.name, entrypoint: p.entrypoint, desiredState: p.desiredState, status: p.status,
  // Whether it's really in its room (not just running), from the runner's latest room check.
  room: roomState(p), roomName: p.roomName, presenceNote: p.presenceNote, presenceAt: p.presenceAt,
  statusMessage: p.statusMessage, lastExitCode: p.lastExitCode, restartCount: p.restartCount, pythonVersion: p.pythonVersion, memoryLimitMb: p.memoryLimitMb, alertsEnabled: p.alertsEnabled, web: { on: p.webEnabled, locked: !!p.webPassword, path: botWebPath(p.uuid, p.webName), idPath: botWebPath(p.uuid), siteUrl: botSiteUrl(p.uuid, p.webName, botSiteDomain()), siteDomain: botSiteDomain(), name: p.webName ?? null, suggestedName: webNameOf(p.name), port: botWebPort(p.id) },
  lastStartedAt: p.lastStartedAt, agentState: p.agentState, autoFix: p.autoFix, dailyCheckup: p.dailyCheckup, lastCheckupAt: p.lastCheckupAt, createdAt: p.createdAt, updatedAt: p.updatedAt,
  // Where it runs: no hostId = KojyAI's server; a hostId without a server = waiting for a free one.
  hostId: p.hostId, hostServer: p.hostServer,
  // Step 40: its public page, if the owner made one.
  publicPage: p.publicSlug ? { slug: p.publicSlug, about: p.publicAbout ?? "", invite: p.publicInvite ?? "" } : null,
});

/** Where the bot ran before a move, for the runner to stop it there. */
/** Step 39: the secrets the bot's code can't start without that aren't set. */
async function neededSecrets(ctx: { db: any }, project: typeof botProjects.$inferSelect): Promise<string[]> {
  try {
    const set = new Set((await ctx.db.select({ key: projectSecrets.key }).from(projectSecrets).where(eq(projectSecrets.projectId, project.id)) as { key: string }[]).map((r) => r.key));
    const files = listFiles(project.uuid)
      .filter((f) => !f.isDir && f.size < 512 * 1024 && /\.(py|m?js|cjs)$|(^|\/)\.env\.example$/.test(f.path) && !f.path.startsWith("node_modules/"))
      .slice(0, 300)
      .map((f) => ({ path: f.path, text: readProjectFile(project.uuid, f.path).content }));
    return missingSecrets(!isStartCmd(project.entrypoint ?? ""), files, set);
  } catch {
    return []; // never stops a start on its own
  }
}

const placement = (p: typeof botProjects.$inferSelect) => (p.hostId && p.hostServer ? { hostId: p.hostId, server: p.hostServer } : null);

async function saveSecret(db: any, projectId: number, key: string, value: string) {
  const valueVault = encryptApiKey(value);
  await db.insert(projectSecrets).values({ projectId, key, valueVault })
    .onConflictDoUpdate({ target: [projectSecrets.projectId, projectSecrets.key], set: { valueVault, updatedAt: new Date() } });
}

const secretKey = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "Letters, numbers and _ only")
  .refine((k) => !RESERVED_KEYS.test(k), "That name is set by KojyAI and can't be a secret.");

/** The runner's answer for the Discord panel (apps/runner/src/discordPanel.ts). */
export interface DiscordAnswer {
  ok: boolean; msg?: string; running: boolean;
  invite: { url: string; permissions: string[] } | null;
  portal: string[]; testServer: string | null;
  live: { servers: number | null; members: number | null; seenAt: number | null; syncs: { scope: string; commands: number; at: number }[] } | null;
}

/** Commands used in the last `days` days (from the Discord hook's reports): per command and per day. */
async function discordCommandStats(db: any, projectId: number, days: number) {
  const since = new Date(Date.now() - days * 86_400_000);
  const where = and(eq(schema.botActivity.source, "project"), eq(schema.botActivity.sourceId, projectId), eq(schema.botActivity.kind, "command"), gte(schema.botActivity.createdAt, since));
  const commands = await db.select({
    name: schema.botActivity.actorName,
    uses: sql<number>`count(*)::int`,
    errors: sql<number>`count(*) filter (where ${schema.botActivity.detail} <> 'ok')::int`,
    avgMs: sql<number>`coalesce(avg(${schema.botActivity.amount}), 0)::int`,
    maxMs: sql<number>`coalesce(max(${schema.botActivity.amount}), 0)::int`,
  }).from(schema.botActivity).where(where).groupBy(schema.botActivity.actorName).orderBy(desc(sql`count(*)`)).limit(50);
  const perDay = await db.select({ day: sql<string>`to_char(date_trunc('day', ${schema.botActivity.createdAt}), 'YYYY-MM-DD')`, uses: sql<number>`count(*)::int` })
    .from(schema.botActivity).where(where).groupBy(sql`1`).orderBy(sql`1`);
  return { commands: commands as { name: string | null; uses: number; errors: number; avgMs: number; maxMs: number }[], perDay: perDay as { day: string; uses: number }[] };
}

/** The runner's answer for the room panel (apps/runner/src/roomPanel.ts). */
export interface RoomAnswer {
  ok: boolean; msg?: string; running: boolean; room?: string;
  feed: { at: number; kind: "said" | "join" | "leave" | "tip"; who: string | null; text: string | null }[];
  users?: { id: string; n: string; p: { x: number; y: number; z: number; facing: string } | null }[];
  spots?: Record<string, { x: number; y: number; z: number; facing: string }>;
}

export const projectsRouter = router({
  list: permittedProc("bots:read").query(async ({ ctx }) => {
    const orgId = await resolveOrgId(ctx);
    const rows = await ctx.db.select().from(botProjects).where(eq(botProjects.orgId, orgId)).orderBy(desc(botProjects.updatedAt));
    return rows.map(publicProject);
  }),

  get: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const secrets = await ctx.db.select({ key: projectSecrets.key, updatedAt: projectSecrets.updatedAt })
      .from(projectSecrets).where(eq(projectSecrets.projectId, project.id)).orderBy(asc(projectSecrets.key));
    let host: { id: number; provider: string; label: string; account: string; server: string | null } | null = null;
    if (project.hostId) {
      const [h] = await ctx.db.select({ id: botHosts.id, provider: botHosts.provider, account: botHosts.account }).from(botHosts)
        .where(and(eq(botHosts.id, project.hostId), eq(botHosts.orgId, project.orgId))).limit(1);
      if (h) host = { ...h, label: botHostProvider(h.provider)?.label ?? h.provider, server: project.hostServer };
    }
    // When the runner isn't alive, what the page shows may be out of date: the page says so.
    const heartbeat = await getRedis()?.get("runner:heartbeat").catch(() => null);
    return { ...publicProject(project), secrets, host, runnerOnline: runnerAlive(heartbeat) };
  }),

  /** Starter bots for the Studio's "New bot" page. */
  templates: permittedProc("bots:read").query(() =>
    BOT_TEMPLATES.map((t) => ({ id: t.id, platform: t.platform, name: t.name, emoji: t.emoji, description: t.description, commands: starterCommands(t) }))),

  /**
   * New Python bot. Optionally from a template (ready to run once its secrets
   * are in) and/or a description — then Kojy starts building or setting it up
   * in the bot's chat right away (what Bot Composer used to do).
   */
  create: permittedProc("bots:create")
    .input(z.object({
      name: z.string().trim().min(1).max(150),
      templateId: z.string().max(40).optional(),
      description: z.string().trim().max(4000).optional(),
      /** Import the code from this GitHub repository (instead of a template). */
      gitUrl: z.string().trim().max(300).optional(),
      gitBranch: z.string().trim().max(100).refine((b) => b === "" || isSafeBranch(b), "Not a valid branch name").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const orgId = await resolveOrgId(ctx);
      const existing = await ctx.db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.orgId, orgId));
      if (existing.length >= MAX_PROJECTS_PER_ORG) {
        throw new TRPCError({ code: "FORBIDDEN", message: `You can have up to ${MAX_PROJECTS_PER_ORG} projects.` });
      }
      const template = input.templateId ? BOT_TEMPLATES.find((t) => t.id === input.templateId) : undefined;
      if (input.templateId && !template) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown template" });
      const gitUrl = input.gitUrl ? normalizeGitHubUrl(input.gitUrl) : null;
      if (input.gitUrl && !gitUrl) throw new TRPCError({ code: "BAD_REQUEST", message: "Use a GitHub repository address like https://github.com/you/your-bot." });
      if (gitUrl && template) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a starter bot or a GitHub repository, not both." });

      const uuid = randomUUID();
      const [row] = await ctx.db.insert(botProjects)
        .values({ uuid, orgId, ownerId: ctx.user.id, name: input.name, entrypoint: template?.entrypoint ?? "" }).returning();
      ensureProjectDir(uuid);
      if (template) for (const [file, content] of Object.entries(template.files)) writeProjectFile(uuid, file, content);

      // From GitHub: the runner clones it (as the bot's sandbox user). A failed
      // import still leaves the bot, empty, with the reason to show.
      let imported: { ok: boolean; message: string; entrypoint: string | null } | null = null;
      if (gitUrl) {
        imported = await importRepo(ctx.db, row!, gitUrl, input.gitBranch || undefined)
          .catch((err: Error) => ({ ok: false, message: err.message, entrypoint: null }));
        if (imported.entrypoint) row!.entrypoint = imported.entrypoint;
      }

      const asks = input.description?.trim();
      if (imported?.ok) {
        const intro = `I imported this bot from GitHub (${gitUrl!.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "")}).${asks ? ` I'd like these changes: ${asks}` : ""} Look through the code and briefly tell me what it does${row!.entrypoint ? "" : ", set the entrypoint"}, check it, test it in the fake room, then ask me for the secrets it needs.`;
        await addToThread(ctx.db, `project:${row!.id}`, row!.id, "user", "text", intro);
        await control(uuid, "agent").catch(() => undefined);
      } else if (template || asks) {
        const intro = template
          ? `This bot was created from the ${template.name} template (${template.description}).${asks ? ` I'd like these changes: ${asks}` : ""} Briefly tell me what it does, ${asks ? "make the changes (plan first if they're big), " : ""}${template.files["package.json"] ? "check it (Node.js: it installs its packages and starts with run: node index.js; read get_logs after a start)" : template.platform === "discord" ? `test it in the fake Discord with test_discord (try: ${template.tryChat.join(", ")})` : template.platform === "telegram" ? `test it in the fake Telegram with test_telegram (try: ${template.tryChat.join(", ")})` : `test it in the fake room (try: ${template.tryChat.join(", ")})`}, then ask me for the secrets it needs.`
          : `Build a new Highrise bot called "${input.name}": ${asks}\n\nStart small: write a working first version (Python, highrise-bot-sdk), set the entrypoint, check it and test it in the fake room. Then ask me for the secrets it needs (at least HIGHRISE_ROOM_ID and HIGHRISE_BOT_TOKEN).`;
        await addToThread(ctx.db, `project:${row!.id}`, row!.id, "user", "text", intro);
        await control(uuid, "agent").catch(() => undefined); // no runner/Redis: the chat waits
      }
      await emitAuditLog(ctx.db, { orgId, actorId: ctx.user.id, actorType: "user", action: "project.create", resourceType: "project", resourceId: uuid, afterState: { template: template?.id ?? null, git: gitUrl } });
      return { ...publicProject(row!), importError: imported && !imported.ok ? imported.message : null };
    }),

  update: permittedProc("bots:update")
    .input(projectId.extend({
      name: z.string().trim().min(1).max(150).optional(), entrypoint: entrypoint.or(z.literal("")).optional(),
      // Step 34: null = the server's default Python.
      pythonVersion: z.enum(PYTHON_VERSIONS).nullable().optional(),
      // Step 35: the bot's memory limit (MB).
      memoryLimitMb: z.number().int().min(128).max(Number(process.env.KOJY_MAX_BOT_MEMORY_MB ?? 4096)).optional(),
      // Step 36: send this bot's problems to the owner's alert channels.
      alertsEnabled: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const entry = input.entrypoint !== undefined ? input.entrypoint : project.entrypoint;
      if (input.pythonVersion && input.pythonVersion !== "3.11" && entry && !isStartCmd(entry)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Highrise bots run on Python 3.11 (what the Highrise SDK needs)." });
      }
      const [row] = await ctx.db.update(botProjects)
        .set({ ...(input.name !== undefined && { name: input.name }), ...(input.entrypoint !== undefined && { entrypoint: input.entrypoint }), ...(input.pythonVersion !== undefined && { pythonVersion: input.pythonVersion }), ...(input.memoryLimitMb !== undefined && { memoryLimitMb: input.memoryLimitMb }), ...(input.alertsEnabled !== undefined && { alertsEnabled: input.alertsEnabled }) })
        .where(eq(botProjects.id, project.id)).returning();
      return publicProject(row!);
    }),

  /**
   * Step 40: turn the bot's public page on (with an address, an about text and
   * an invite link) or off (slug null). Only the name, about, commands, status
   * and invite link are ever shown there.
   */
  setPublic: permittedProc("bots:update")
    .input(projectId.extend({
      slug:   z.string().trim().toLowerCase().max(50).nullable(),
      about:  z.string().max(2000).default(""),
      invite: z.string().trim().max(300).default(""),
    }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      if (input.slug === null) {
        await ctx.db.update(botProjects).set({ publicSlug: null }).where(eq(botProjects.id, project.id));
        return { slug: null };
      }
      const slug = input.slug || publicSlugOf(project.name);
      if (!PUBLIC_SLUG_RE.test(slug)) throw new TRPCError({ code: "BAD_REQUEST", message: "Use 2–50 letters, numbers and dashes for the address." });
      if (input.invite && !/^https:\/\/\S+$/.test(input.invite)) throw new TRPCError({ code: "BAD_REQUEST", message: "The invite link must start with https://" });
      const [taken] = await ctx.db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.publicSlug, slug)).limit(1);
      if (taken && taken.id !== project.id) throw new TRPCError({ code: "CONFLICT", message: `The address /bot/${slug} is taken. Try another.` });
      await ctx.db.update(botProjects).set({ publicSlug: slug, publicAbout: input.about, publicInvite: input.invite || null }).where(eq(botProjects.id, project.id));
      return { slug };
    }),

  /** Step 35: memory and CPU over the last 10 minutes, the limit, and the folder's size. */
  resources: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const r = await askRunner<{ running: boolean; samples: { at: number; mb: number; cpu: number }[]; diskMb: number; diskWarnMb: number }>(project.uuid, "resources", {}, 15_000);
    return { ...r, limitMb: project.memoryLimitMb };
  }),

  /** Step 36: the bot's recent alerts (newest first). */
  alerts: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select().from(schema.botAlerts).where(eq(schema.botAlerts.projectId, project.id)).orderBy(desc(schema.botAlerts.openedAt)).limit(20);
    return rows.map((a) => ({ id: a.id, kind: a.kind, ...alertText(a.kind as AlertKind, project.name, a.detail), openedAt: a.openedAt, closedAt: a.closedAt, sentAt: a.sentAt, sentTo: a.sentTo, error: a.error }));
  }),

  /** Step 37: 30 days of uptime (from "down" alerts) and a timeline of problems, fixes and alerts. */
  history: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const now = Date.now(), DAY = 86_400_000;
    const from = Math.max(now - 30 * DAY, project.createdAt.getTime());
    const downs = await ctx.db.select({ openedAt: schema.botAlerts.openedAt, closedAt: schema.botAlerts.closedAt }).from(schema.botAlerts)
      .where(and(eq(schema.botAlerts.projectId, project.id), eq(schema.botAlerts.kind, "down"), or(isNull(schema.botAlerts.closedAt), gte(schema.botAlerts.closedAt, new Date(from)))));
    // A "down" alert opens a minute after the bot stopped: that minute counts.
    const spans = downs.map((d) => [d.openedAt.getTime() - 60_000, d.closedAt?.getTime() ?? now] as const);
    const downIn = (a: number, b: number) => spans.reduce((t, [s, e]) => t + Math.max(0, Math.min(e, b) - Math.max(s, a)), 0);
    const days: { day: string; uptime: number | null }[] = [];
    const today = Math.floor(now / DAY) * DAY;
    for (let d = today - 29 * DAY; d <= today; d += DAY) {
      const a = Math.max(d, from), b = Math.min(d + DAY, now);
      days.push({ day: new Date(d).toISOString().slice(0, 10), uptime: b > a ? +(100 - (downIn(a, b) / (b - a)) * 100).toFixed(2) : null });
    }
    const total = now - from;
    const incidents = await ctx.db.select({ summary: schema.botIncidents.summary, category: schema.botIncidents.category, data: schema.botIncidents.data, firstSeenAt: schema.botIncidents.firstSeenAt })
      .from(schema.botIncidents).where(and(eq(schema.botIncidents.projectId, project.id), gte(schema.botIncidents.lastSeenAt, new Date(from))));
    const events: { at: number; kind: "problem" | "fix" | "alert"; text: string }[] = [];
    for (const i of incidents) {
      const tl = i.data?.timeline ?? [];
      if (!tl.length) events.push({ at: i.firstSeenAt.getTime(), kind: "problem", text: i.summary || i.category });
      for (const t of tl) events.push({ at: t.at, kind: /fix|put back|resolved|went away/i.test(t.what) ? "fix" : "problem", text: `${i.summary || i.category}: ${t.what}` });
    }
    const alerts = await ctx.db.select().from(schema.botAlerts).where(and(eq(schema.botAlerts.projectId, project.id), gte(schema.botAlerts.openedAt, new Date(from))));
    for (const a of alerts) {
      const { title } = alertText(a.kind as AlertKind, project.name, a.detail);
      events.push({ at: a.openedAt.getTime(), kind: "alert", text: `${title}${a.sentTo ? ` (sent to ${a.sentTo})` : ""}` });
      if (a.closedAt) events.push({ at: a.closedAt.getTime(), kind: "fix", text: `${title}: over` });
    }
    events.sort((x, y) => y.at - x.at);
    return { uptime30: total > 0 ? +(100 - (downIn(from, now) / total) * 100).toFixed(2) : null, days, events: events.slice(0, 100) };
  }),

  /** Step 36: where the user's alerts go. Secrets aren't sent back: only whether they're set. */
  alertSettings: permittedProc("bots:read").query(async ({ ctx }) => {
    const [row] = await ctx.db.select().from(schema.alertSettings).where(eq(schema.alertSettings.userId, ctx.user.id)).limit(1);
    return {
      email: row?.email ?? false, emailAvailable: emailReady(),
      discord: row?.discordWebhook ? `…${row.discordWebhook.slice(-6)}` : null,
      telegram: row?.telegramToken && row.telegramChatId ? { chatId: row.telegramChatId } : null,
      quietStart: row?.quietStart ?? null, quietEnd: row?.quietEnd ?? null, timeZone: row?.timeZone ?? "UTC", weeklyReport: row?.weeklyReport ?? false,
    };
  }),

  setAlertSettings: permittedProc("bots:update")
    .input(z.object({
      email: z.boolean().optional(),
      discordWebhook: z.string().trim().max(300).nullable().optional(),
      telegram: z.object({ token: z.string().trim().max(100), chatId: z.string().trim().max(40) }).nullable().optional(),
      quiet: z.object({ start: z.number().int().min(0).max(23), end: z.number().int().min(0).max(23) }).nullable().optional(),
      timeZone: z.string().trim().max(64).optional(),
      weeklyReport: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const bad = (message: string): never => { throw new TRPCError({ code: "BAD_REQUEST", message }); };
      if (input.discordWebhook) { const p = discordWebhookProblem(input.discordWebhook); if (p) bad(p); }
      if (input.telegram) { const p = telegramProblem(input.telegram.token, input.telegram.chatId); if (p) bad(p); }
      if (input.timeZone) { const p = timeZoneProblem(input.timeZone); if (p) bad(p); }
      const set: Partial<typeof schema.alertSettings.$inferInsert> = {
        ...(input.email !== undefined && { email: input.email }),
        ...(input.discordWebhook !== undefined && { discordWebhook: input.discordWebhook || null }),
        ...(input.telegram !== undefined && { telegramToken: input.telegram ? encryptApiKey(input.telegram.token) : null, telegramChatId: input.telegram?.chatId ?? null }),
        ...(input.quiet !== undefined && { quietStart: input.quiet?.start ?? null, quietEnd: input.quiet?.end ?? null }),
        ...(input.timeZone !== undefined && { timeZone: input.timeZone }),
        // Switching the weekly report on starts its week now.
        ...(input.weeklyReport !== undefined && { weeklyReport: input.weeklyReport, lastWeeklyAt: input.weeklyReport ? new Date() : null }),
      };
      await ctx.db.insert(schema.alertSettings).values({ userId: ctx.user.id, ...set })
        .onConflictDoUpdate({ target: schema.alertSettings.userId, set: { ...set, updatedAt: new Date() } });
      return { ok: true };
    }),

  /** Step 36: sends a test message to every channel that's set, and says which worked. */
  testAlert: permittedProc("bots:update").mutation(async ({ ctx }) => {
    const limit = await checkRateLimit(getRedis(), String(ctx.user.id), { windowMs: 60_000, maxHits: 5, keyPrefix: "rl:alert-test" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Wait a minute before sending another test." });
    const [row] = await ctx.db.select().from(schema.alertSettings).where(eq(schema.alertSettings.userId, ctx.user.id)).limit(1);
    let token: string | null = null;
    if (row?.telegramToken) { try { token = decryptApiKey(row.telegramToken); } catch { token = null; } }
    const ch = row ? { email: row.email, discordWebhook: row.discordWebhook, telegramToken: token, telegramChatId: row.telegramChatId, quietStart: null, quietEnd: null, timeZone: row.timeZone } : null;
    if (!ch) throw new TRPCError({ code: "BAD_REQUEST", message: "Add a Discord webhook, a Telegram bot or email first." });
    const [owner] = await ctx.db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.user.id)).limit(1);
    const r = await deliverAlert(ch, { title: "KojyAI test alert", body: "Alerts about your bots will look like this." }, owner?.email);
    if (!r.sent.length && !r.failed.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Add a Discord webhook, a Telegram bot or email first." });
    return r;
  }),

  /** Step 34: the bot's scheduled jobs, with when each runs next. */
  jobs: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select().from(schema.botJobs).where(eq(schema.botJobs.projectId, project.id)).orderBy(asc(schema.botJobs.id));
    return rows.map((j) => {
      const cron = parseCron(j.schedule);
      return { id: j.id, command: j.command, schedule: j.schedule, timezone: j.timezone, enabled: j.enabled, lastRunAt: j.lastRunAt, lastExit: j.lastExit, lastOutput: j.lastOutput,
        nextRunAt: j.enabled && typeof cron !== "string" ? nextRun(cron, new Date(), j.timezone) : null };
    });
  }),

  jobAdd: permittedProc("bots:update")
    .input(projectId.extend({ command: z.string().trim().min(1).max(300).regex(/^[^\r\n\0]+$/, "One line"), schedule: z.string().trim().max(100), timezone: z.string().max(64).default("UTC") }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const cron = parseCron(input.schedule);
      if (typeof cron === "string") throw new TRPCError({ code: "BAD_REQUEST", message: cron });
      if (!isTimeZone(input.timezone)) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown time zone." });
      if (cron.sets[0]!.size > 12) throw new TRPCError({ code: "BAD_REQUEST", message: "Jobs run at most every 5 minutes." });
      const count = await ctx.db.select({ id: schema.botJobs.id }).from(schema.botJobs).where(eq(schema.botJobs.projectId, project.id));
      if (count.length >= 10) throw new TRPCError({ code: "BAD_REQUEST", message: "A bot can have 10 scheduled jobs at most." });
      const [row] = await ctx.db.insert(schema.botJobs).values({ projectId: project.id, command: input.command, schedule: input.schedule.replace(/\s+/g, " "), timezone: input.timezone }).returning();
      return { id: row!.id };
    }),

  jobSet: permittedProc("bots:update").input(projectId.extend({ jobId: z.number().int(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.update(schema.botJobs).set({ enabled: input.enabled }).where(and(eq(schema.botJobs.id, input.jobId), eq(schema.botJobs.projectId, project.id)));
    return { ok: true };
  }),

  jobDelete: permittedProc("bots:update").input(projectId.extend({ jobId: z.number().int() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.delete(schema.botJobs).where(and(eq(schema.botJobs.id, input.jobId), eq(schema.botJobs.projectId, project.id)));
    return { ok: true };
  }),

  jobRun: permittedProc("bots:update").input(projectId.extend({ jobId: z.number().int() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const limit = await checkRateLimit(getRedis(), String(ctx.user.id), { windowMs: 60_000, maxHits: 6, keyPrefix: "rl:job-run" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Wait a minute before running it again." });
    const r = await askRunner<{ ok: boolean; msg?: string }>(project.uuid, "job_run", { jobId: input.jobId }, 15_000);
    if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg ?? "Couldn't run it." });
    return r;
  }),

  /** Step 34: turn the bot's web address on or off, and set or clear its password. */
  setWeb: permittedProc("bots:update")
    .input(projectId.extend({ on: z.boolean(), password: z.string().min(6).max(100).nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      if (input.on && !isStartCmd(project.entrypoint)) throw new TRPCError({ code: "BAD_REQUEST", message: "Web addresses are for bots started with a command (run: …) that serve a web page." });
      const [row] = await ctx.db.update(botProjects)
        .set({ webEnabled: input.on, ...(input.password !== undefined && { webPassword: input.password === null ? null : hashWebPassword(input.password) }) })
        .where(eq(botProjects.id, project.id)).returning();
      return publicProject(row!);
    }),

  /** A custom name for the web address (/b/<name>/), or null to use the bot's id only. The id link keeps working. */
  setWebName: permittedProc("bots:update")
    .input(projectId.extend({ name: z.string().trim().toLowerCase().max(60).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      if (input.name !== null) {
        const problem = webNameProblem(input.name);
        if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
        const [taken] = await ctx.db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.webName, input.name)).limit(1);
        if (taken && taken.id !== project.id) throw new TRPCError({ code: "CONFLICT", message: `The link /b/${input.name}/ is taken. Try another.` });
      }
      try {
        const [row] = await ctx.db.update(botProjects).set({ webName: input.name }).where(eq(botProjects.id, project.id)).returning();
        return publicProject(row!);
      } catch (e) {
        // Two owners picking the same name at once: the unique index decides.
        if ((e as { code?: string }).code === "23505") throw new TRPCError({ code: "CONFLICT", message: `The link /b/${input.name}/ is taken. Try another.` });
        throw e;
      }
    }),

  delete: permittedProc("bots:delete").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    // Stops the bot (here or on its bot host) and removes its Python environment on the runner.
    const where = placement(project);
    // On a bot host: everything KojyAI put there goes too — the code it uploaded and the bot's
    // data/ and database files (the server itself is the owner's and stays).
    const hostFiles = where ? hostFilesOf(project) : [];
    // The runner removes its folders too, files the bot itself made included (the API's user can't).
    await control(project.uuid, "purge", where ? { projectId: project.id, host: where, orgId: project.orgId, files: hostFiles } : { projectId: project.id }).catch(() => undefined);
    stopRadio(project.uuid);
    await ctx.db.delete(projectSecrets).where(eq(projectSecrets.projectId, project.id));
    await ctx.db.delete(schema.botIncidents).where(eq(schema.botIncidents.projectId, project.id));
    await ctx.db.delete(schema.botReports).where(eq(schema.botReports.projectId, project.id));
    await ctx.db.delete(schema.botActivity).where(and(eq(schema.botActivity.source, "project"), eq(schema.botActivity.sourceId, project.id)));
    await ctx.db.delete(projectMessages).where(eq(projectMessages.projectId, project.id));
    await ctx.db.delete(schema.agentMemories).where(eq(schema.agentMemories.projectId, project.id));
    await ctx.db.delete(schema.agentWorkLog).where(eq(schema.agentWorkLog.thread, `project:${project.id}`));
    await ctx.db.delete(schema.roomTests).where(eq(schema.roomTests.projectId, project.id));
    await ctx.db.delete(botProjects).where(eq(botProjects.id, project.id));
    // Step 30: the first copy of a deleted original becomes the one the others copy from.
    const orphans = await ctx.db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.copyOf, project.id)).orderBy(asc(botProjects.id));
    if (orphans.length) {
      await ctx.db.update(botProjects).set({ copyOf: orphans[0]!.id }).where(eq(botProjects.copyOf, project.id));
      await ctx.db.update(botProjects).set({ copyOf: null }).where(eq(botProjects.id, orphans[0]!.id));
    }
    // What the API's user can remove; the runner removes the bot's own files. Never fails the delete.
    for (const remove of [removeProjectDir, removeSnapshots, removeBotBackups]) {
      try { remove(project.uuid); } catch { /* the runner removes the rest */ }
    }
    await getRedis()?.hdel(GIT_WATCH_KEY, project.uuid).catch(() => undefined); // step 27: no watching a deleted bot
    await ctx.db.delete(schema.botJobs).where(eq(schema.botJobs.projectId, project.id)); // step 34: its scheduled jobs
    await ctx.db.delete(schema.botAlerts).where(eq(schema.botAlerts.projectId, project.id)); // step 36: its alerts
    await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.delete", resourceType: "project", resourceId: project.uuid });
    return { success: true };
  }),

  // ── files ──────────────────────────────────────────────────────────────────

  /** Upload a zip of the bot (base64). Keeps the bot's existing data/ and *.db files. */
  uploadZip: permittedProc("bots:update")
    .input(projectId.extend({
      // Small zips inline (base64, 30 MB); big ones are streamed first to /uploads/zip (200 MB) and named here.
      zipBase64: z.string().min(1).max(Math.ceil(MAX_UPLOAD_BYTES * 4 / 3) + 4).optional(),
      uploadId: z.string().max(80).optional(),
    }).refine((v) => !!v.zipBase64 !== !!v.uploadId, { message: "Send the zip or an upload id." }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const zipFile = input.uploadId ? uploadedZip(input.uploadId, ctx.user.id) : null;
      if (input.uploadId && !zipFile) throw new TRPCError({ code: "BAD_REQUEST", message: "That upload has expired or isn't yours. Upload the zip again." });
      await zipThrottle(ctx.user.id);
      // An upload replaces the code: keep the old version so it can be undone.
      files(() => snapshotUnlessRecent(project.uuid, "Before uploading new code", 0));
      let result: Awaited<ReturnType<typeof extractZip>>;
      try {
        result = await filesAsync(() => (zipFile ? extractZipFile(project.uuid, zipFile) : extractZip(project.uuid, Buffer.from(input.zipBase64!, "base64"))));
      } finally {
        if (input.uploadId) discardUpload(input.uploadId);
      }
      // Step 27: Replit leftovers (keep_alive, Replit's database, its run line).
      const fixed = files(() => applyImportFixes(project.uuid));
      let detected: string | null = null;
      if (!project.entrypoint) {
        detected = fixed.entrypoint ?? detectEntrypoint(project.uuid);
        if (detected) await ctx.db.update(botProjects).set({ entrypoint: detected }).where(eq(botProjects.id, project.id));
      } else {
        await ctx.db.update(botProjects).set({ updatedAt: new Date() }).where(eq(botProjects.id, project.id));
      }
      await noteOwnerEdit(ctx.db, project.id, `The owner uploaded new code (${result.written} files). Files you read before may have changed: read them again.${fixed.notes.length ? ` KojyAI changed on import: ${fixed.notes.join(" ")}` : ""}`);
      reportAfterUpload(project.uuid);
      // Step 41: tokens written in the uploaded code (where and which kind, never the value).
      const tokens = files(() => Object.entries(codeFileMap(project.uuid)).flatMap(([rel, text]) => findTokens(rel, text)).slice(0, 20));
      return { ...result, entrypoint: detected ?? project.entrypoint, importNotes: fixed.notes, tokens };
    }),

  listFiles: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => listFiles(project.uuid));
  }),

  readFile: permittedProc("bots:read").input(projectId.extend({ path: relPath })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => readProjectFile(project.uuid, input.path));
  }),

  writeFile: permittedProc("bots:update")
    .input(projectId.extend({ path: relPath, content: z.string().max(1024 * 1024) }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const rel = files(() => cleanRelPath(input.path));
      files(() => snapshotUnlessRecent(project.uuid, OWNER_EDIT_REASON, OWNER_EDIT_SNAPSHOT_GAP_MS));
      files(() => writeProjectFile(project.uuid, rel, input.content));
      await ctx.db.update(botProjects).set({ updatedAt: new Date() }).where(eq(botProjects.id, project.id));
      await noteOwnerEdit(ctx.db, project.id, `The owner edited ${rel} in the code editor. Read it again before changing it; don't undo their change.`);
      return { success: true, path: rel };
    }),

  deleteFile: permittedProc("bots:update").input(projectId.extend({ path: relPath })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rel = files(() => cleanRelPath(input.path));
    files(() => snapshotUnlessRecent(project.uuid, OWNER_EDIT_REASON, OWNER_EDIT_SNAPSHOT_GAP_MS));
    files(() => deleteProjectPath(project.uuid, rel));
    await noteOwnerEdit(ctx.db, project.id, `The owner deleted ${rel} in the code editor.`);
    return { success: true };
  }),

  /**
   * The whole bot as a base64 zip: code AND saved data (data/, bot.db), with
   * databases copied safely even while the bot runs. Re-uploading it keeps
   * the data already on the server (see extractZip).
   */
  /** Every command the bot answers, read from its code by the runner (nothing runs). */
  /** The report card: the newest one, whether a check is running, and the history (newest first). */
  report: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select({ id: schema.botReports.id, status: schema.botReports.status, trigger: schema.botReports.trigger, reds: schema.botReports.reds, warns: schema.botReports.warns, createdAt: schema.botReports.createdAt })
      .from(schema.botReports).where(eq(schema.botReports.projectId, project.id)).orderBy(desc(schema.botReports.id)).limit(20);
    const fresh = Date.now() - 15 * 60_000;
    const running = rows.some((r) => r.status === "running" && r.createdAt.getTime() > fresh);
    const latest = rows.find((r) => r.status === "done");
    const [full] = latest ? await ctx.db.select({ data: schema.botReports.data }).from(schema.botReports).where(eq(schema.botReports.id, latest.id)).limit(1) : [];
    return {
      running,
      report: (full?.data ?? null) as BotReport | null,
      history: rows.filter((r) => r.status === "done").map((r) => ({ id: r.id, trigger: r.trigger, reds: r.reds, warns: r.warns, at: r.createdAt })),
    };
  }),

  // ── the test room ─────────────────────────────────────────────────────────

  /**
   * What happened in the bot's test room since line `after` of `session`, and whether it's running.
   * When `session` isn't the room's current one, all of the current one's lines come back with reset.
   */
  testRoomLines: permittedProc("bots:read").input(projectId.extend({ after: z.number().int().min(0).default(0), session: z.string().max(40).optional() })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const redis = getRedis();
    const stopped: Record<string, unknown> = { running: false };
    if (!redis) return { state: stopped, reset: true, lines: [] as Array<{ i: number; s: string; t: number; kind: string; text: string; data?: Record<string, unknown> }> };
    const [state, raw] = await Promise.all([redis.get(`testroom:${project.uuid}:state`), redis.lrange(`testroom:${project.uuid}`, 0, -1)]);
    type Line = { i: number; s: string; t: number; kind: string; text: string; data?: Record<string, unknown> };
    const st = (state ? JSON.parse(state) : { running: false }) as Record<string, unknown>;
    const current = typeof st.session === "string" ? st.session : undefined;
    const reset = input.session !== current;
    const lines = raw.map((l: string) => { try { return JSON.parse(l) as Line; } catch { return null; } })
      .filter((l): l is Line => !!l && l.s === current && (reset || l.i > input.after));
    return { state: st, reset, lines };
  }),

  testRoomStart: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return testRoom<{ session: string; platform: string }>(project.uuid, "start");
  }),

  testRoomSend: permittedProc("bots:update").input(projectId.extend({ event: z.record(z.unknown()) })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    if (JSON.stringify(input.event).length > 8000) throw new TRPCError({ code: "BAD_REQUEST", message: "That's too long for the test room." });
    return testRoom<{ sent: boolean }>(project.uuid, "send", { event: input.event });
  }),

  testRoomStop: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return testRoom<{ stopped: boolean }>(project.uuid, "stop");
  }),

  testRoomReplay: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return testRoom<{ session: string; platform: string }>(project.uuid, "replay");
  }),

  testRoomSave: permittedProc("bots:update").input(projectId.extend({ name: z.string().trim().min(1).max(80) })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return testRoom<{ saved: string }>(project.uuid, "save", { name: input.name });
  }),

  /** "Test all": the runner makes a new card (about a minute); report shows it when it's done. */
  runReport: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const limit = await checkRateLimit(getRedis(), String(project.id), { windowMs: 3_600_000, maxHits: 12, keyPrefix: "rl:project:report" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `This bot was checked many times this hour — try again in ${Math.ceil((limit.retryAfter ?? 60) / 60)} min.` });
    return inspectBot<{ started: boolean }>(project.uuid, "report", 15_000);
  }),

  commands: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return inspectBot<BotCommands>(project.uuid, "commands");
  }),

  download: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await zipThrottle(ctx.user.id);
    const { zip } = await filesAsync(() => botArchive(project.uuid, project.name, false));
    return { filename: `${safeName(project.name)}.zip`, zipBase64: Buffer.from(zip).toString("base64") };
  }),

  // ── backups (step 10) ──────────────────────────────────────────────────────

  /** The kept copies of this bot (nightly, 14 nights; and the copy made before each restore). */
  backups: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => listBotBackups(project.uuid)).map((b) => ({
      id: b.id, kind: b.kind, at: b.at, size: b.size, files: b.files, databases: b.databases, skipped: b.skipped, unsteady: b.unsteady, unreadable: b.unreadable ?? [],
    }));
  }),

  downloadBackup: permittedProc("bots:read").input(projectId.extend({ backupId: backupId }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      await zipThrottle(ctx.user.id);
      const zip = files(() => readBotBackup(project.uuid, input.backupId));
      const label = input.backupId.startsWith("r") ? `before-restore-${new Date(Number(input.backupId.slice(1))).toISOString().slice(0, 16).replace(/[:T]/g, "-")}` : input.backupId;
      return { filename: `${safeName(project.name)}-backup-${label}.zip`, zipBase64: Buffer.from(zip).toString("base64") };
    }),

  /**
   * Puts the whole bot back as it was in a kept copy: code, data/ and
   * databases. The bot must be stopped (its database can't be swapped under
   * it). The bot as it is now is kept first, so this can be undone.
   */
  restoreBackup: permittedProc("bots:update").input(projectId.extend({ backupId: backupId }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      if (project.agentState === "working") throw new TRPCError({ code: "CONFLICT", message: "Stop the AI first." });
      if (project.desiredState === "running" || ["running", "starting", "installing"].includes(project.status)) {
        throw new TRPCError({ code: "CONFLICT", message: "Stop the bot first: its saved data can't be replaced while it runs." });
      }
      await zipThrottle(ctx.user.id);
      const result = await filesAsync(() => restoreBotBackup(project.uuid, input.backupId, project.name));
      if (!result.changed) return { success: true, changed: 0, databases: [], undoId: null };
      const when = input.backupId.startsWith("r")
        ? `just before an earlier restore (${new Date(Number(input.backupId.slice(1))).toISOString().replace("T", " ").slice(0, 16)} UTC)`
        : `the night of ${input.backupId}`;
      const data = result.databases.length ? `its code and saved data (${result.databases.join(", ")})` : "its code and saved data";
      await ctx.db.insert(projectMessages).values({
        thread: `project:${project.id}`, projectId: project.id, role: "user", kind: "event",
        content: `The owner restored the whole bot from its backup of ${when}: ${data} are back as they were then (${result.changed} file${result.changed === 1 ? "" : "s"} changed). ${result.undoId ? "The bot as it was just before is kept as a backup too. " : ""}Start the bot to use it.`,
      });
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.restore_backup", resourceType: "project", resourceId: project.uuid, afterState: { backupId: input.backupId, changed: result.changed } });
      return { success: true, changed: result.changed, databases: result.databases, undoId: result.undoId };
    }),

  detectEntrypoint: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return { entrypoint: files(() => detectEntrypoint(project.uuid)) };
  }),

  // ── secrets ────────────────────────────────────────────────────────────────

  setSecret: permittedProc("bots:update")
    .input(projectId.extend({
      key: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "Letters, numbers and _ only"),
      value: z.string().max(10_000),
    }))
    .mutation(async ({ ctx, input }) => {
      if (RESERVED_KEYS.test(input.key)) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.key} is set by KojyAI and can't be a secret.` });
      const project = await loadProject(ctx, input.id);
      await saveSecret(ctx.db, project.id, input.key, input.value);
      // Key only — never the value.
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.secret_set", resourceType: "project", resourceId: project.uuid, afterState: { key: input.key } });
      // A bot waiting on this (refused by Highrise, a missing secret) starts again with it now.
      await control(project.uuid, "secrets_changed").catch(() => undefined);
      return { success: true };
    }),

  /** Step 27: tokens written in the bot's code (where, which kind, a short preview — never the value). */
  codeTokens: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => Object.entries(codeFileMap(project.uuid)).flatMap(([rel, text]) => findTokens(rel, text)).slice(0, 20));
  }),

  /** Step 27: one click — saves the token as a secret and changes the code to read it from there. */
  moveTokenToSecret: permittedProc("bots:update")
    .input(projectId.extend({ path: relPath, line: z.number().int().min(1).max(1_000_000), name: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/).optional() }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const current = files(() => readProjectFile(project.uuid, input.path));
      const found = findTokens(input.path, current.content).find((t) => t.line === input.line);
      if (!found) throw new TRPCError({ code: "BAD_REQUEST", message: "There's no token on that line any more." });
      const name = (input.name ?? found.name).toUpperCase();
      if (RESERVED_KEYS.test(name)) throw new TRPCError({ code: "BAD_REQUEST", message: `${name} is set by KojyAI and can't be a secret.` });
      const moved = moveTokenOut(current.content, input.line, name);
      if (!moved) throw new TRPCError({ code: "BAD_REQUEST", message: "Couldn't change that line." });
      files(() => snapshotUnlessRecent(project.uuid, "Before moving a token to Secrets", 0));
      await saveSecret(ctx.db, project.id, name, moved.value);
      files(() => writeProjectFile(project.uuid, input.path, moved.text));
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.secret_set", resourceType: "project", resourceId: project.uuid, afterState: { key: name, movedFrom: input.path } });
      await noteOwnerEdit(ctx.db, project.id, `The owner moved a token out of ${input.path} into the secret ${name} (the code now reads os.environ["${name}"]).`);
      await control(project.uuid, "secrets_changed").catch(() => undefined);
      return { name };
    }),

  deleteSecret: permittedProc("bots:update").input(projectId.extend({ key: z.string().max(100) })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.delete(projectSecrets).where(and(eq(projectSecrets.projectId, project.id), eq(projectSecrets.key, input.key)));
    await control(project.uuid, "secrets_changed").catch(() => undefined);
    return { success: true };
  }),

  // ── chat with the coder AI ─────────────────────────────────────────────────

  /** Messages after `afterId` (poll it), what the AI is doing now, and its state. */
  chatList: permittedProc("bots:read").input(projectId.extend({ afterId: z.number().int().min(0).optional(), beforeId: z.number().int().min(1).optional() }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const thread = await listThread(ctx.db, `project:${project.id}`, input.afterId, input.beforeId, project.uuid);
      return {
        agentState: project.agentState, orgId: project.orgId,
        progress: project.agentState === "working" ? await agentProgress(project.uuid) : null,
        ...thread,
      };
    }),

  chatSend: permittedProc("bots:update").input(projectId.extend({ text: z.string().trim().max(8000), attachments: attachmentsInput })
    .refine((i) => i.text || i.attachments?.length, "Write a message or attach a file."))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      await countKojyMessage(ctx.user);
      await addOwnerMessage(ctx.db, `project:${project.id}`, project.id, input.text, input.attachments);
      await control(project.uuid, "agent");
      return { success: true };
    }),

  /** The owner filled in the AI's "add these secrets" card. */
  chatSubmitSecrets: permittedProc("bots:update")
    .input(projectId.extend({ messageId: z.number().int(), values: z.record(secretKey, z.string().max(10_000)) }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const [row] = await ctx.db.select().from(projectMessages)
        .where(and(eq(projectMessages.id, input.messageId), eq(projectMessages.projectId, project.id), eq(projectMessages.kind, "secret_request"))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That request is gone" });
      const data = (row.data ?? {}) as { card?: { secrets: { name: string }[]; resolved: boolean } };
      const asked = new Set((data.card?.secrets ?? []).map((x) => x.name));
      const entries = Object.entries(input.values).filter(([k, v]) => asked.has(k) && v.trim() !== "");
      if (!entries.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Fill in at least one value." });
      for (const [k, v] of entries) await saveSecret(ctx.db, project.id, k, v.trim());
      const saved = entries.map(([k]) => k);
      await ctx.db.update(projectMessages).set({ data: { ...data, card: { ...data.card, resolved: true, saved } } }).where(eq(projectMessages.id, row.id));
      await ctx.db.insert(projectMessages).values({
        thread: `project:${project.id}`, projectId: project.id, role: "user", kind: "event",
        content: `The owner saved these secrets: ${saved.join(", ")}. Test them (test_secrets), then carry on with the task you were doing (for example start the bot with bot_control and check get_logs). Secrets that can't be tested automatically are fine: continue anyway.`,
      });
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.secret_set", resourceType: "project", resourceId: project.uuid, afterState: { keys: saved } });
      await control(project.uuid, "secrets_changed").catch(() => undefined);
      await control(project.uuid, "agent");
      return { success: true, saved };
    }),

  /** The owner approved Kojy's plan card: mark it and let Kojy carry on. */
  chatApprovePlan: permittedProc("bots:update").input(projectId.extend({ messageId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const [row] = await ctx.db.select().from(projectMessages)
        .where(and(eq(projectMessages.id, input.messageId), eq(projectMessages.thread, `project:${project.id}`), eq(projectMessages.kind, "plan"))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That plan is gone" });
      const data = (row.data ?? {}) as { card?: { title?: string; steps?: string[]; resolved?: boolean } };
      if (data.card?.resolved) return { success: true };
      await ctx.db.update(projectMessages).set({ data: { ...data, card: { ...data.card, resolved: true } } }).where(eq(projectMessages.id, row.id));
      // The steps go with the approval, so Kojy has the plan even when the chat window no longer shows it.
      const steps = (data.card?.steps ?? []).map((st, i) => `${i + 1}. ${st}`).join("\n");
      await addToThread(ctx.db, `project:${project.id}`, project.id, "user", "event",
        `The owner approved the plan "${data.card?.title ?? ""}". Go ahead and build it${steps ? `:\n${steps}` : "."}`);
      // Step 22: the plan becomes the checklist Kojy ticks off (update_todo) as it works.
      if (data.card?.steps?.length) {
        await ctx.db.insert(projectMessages).values({ thread: `project:${project.id}`, projectId: project.id, role: "assistant", kind: "todo",
          content: `Checklist: 0 of ${data.card.steps.length} done`, data: { card: { items: data.card.steps.map((step) => ({ step, done: false })) } } });
      }
      await control(project.uuid, "agent");
      return { success: true };
    }),

  /** The owner declined Kojy's plan: nothing is built and the chat stops waiting (no AI is used). */
  chatRejectPlan: permittedProc("bots:update").input(projectId.extend({ messageId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const [row] = await ctx.db.select().from(projectMessages)
        .where(and(eq(projectMessages.id, input.messageId), eq(projectMessages.thread, `project:${project.id}`), eq(projectMessages.kind, "plan"))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That plan is gone" });
      const data = (row.data ?? {}) as { card?: { title?: string; resolved?: boolean } };
      if (data.card?.resolved) return { success: true };
      await ctx.db.update(projectMessages).set({ data: { ...data, card: { ...data.card, resolved: true, rejected: true } } }).where(eq(projectMessages.id, row.id));
      await addToThread(ctx.db, `project:${project.id}`, project.id, "user", "event", `The owner declined the plan "${data.card?.title ?? ""}". Don't build it.`);
      if (project.agentState === "waiting") await ctx.db.update(botProjects).set({ agentState: "idle" }).where(eq(botProjects.id, project.id));
      return { success: true };
    }),

  /**
   * The coder AI's models and what each used today (the chat's "AI models"
   * circle). Platform-wide, so admins only. Counts come from the runner.
   */
  aiUsage: adminProc.query(async () => readAiUsage(getRedis())),
  /** Settings → AI: the order one job tries the models in (null: back to the default). The runner picks it up within 30s. */
  aiJobOrder: adminProc.input(z.object({ job: z.enum(AI_JOBS as [string, ...string[]]), order: z.array(z.string().max(200)).max(100).nullable() }))
    .mutation(async ({ input }) => {
      const redis = getRedis();
      if (!redis) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Redis is down, so the order can't be saved right now." });
      if (input.order?.length) {
        await redis.hset("ai_jobs", input.job, input.order.join(","));
        await redis.hset("ai_job_orders", input.job, input.order.join(","));
      } else await redis.hdel("ai_jobs", input.job);
      return { ok: true };
    }),
  /** Step 30: this bot and its copies in other rooms (the original first). */
  copies: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const root = project.copyOf ?? project.id;
    const rows = await ctx.db.select({ id: botProjects.uuid, pk: botProjects.id, name: botProjects.name, status: botProjects.status, roomName: botProjects.roomName, copyOf: botProjects.copyOf })
      .from(botProjects).where(and(eq(botProjects.orgId, project.orgId), or(eq(botProjects.id, root), eq(botProjects.copyOf, root)))).orderBy(asc(botProjects.id));
    return rows.length > 1 ? rows.map(({ pk, copyOf, ...r }) => ({ ...r, original: copyOf === null && pk === root, me: r.id === project.uuid })) : [];
  }),

  /** Step 30: the same code as a second bot in another room, with its own room secrets (the rest are copied). */
  copyToRoom: permittedProc("bots:create")
    .input(projectId.extend({
      name: z.string().trim().min(1).max(150),
      roomId: z.string().trim().min(5).max(100),
      botToken: z.string().trim().min(10).max(500),
    }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const existing = await ctx.db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.orgId, project.orgId));
      if (existing.length >= MAX_PROJECTS_PER_ORG) throw new TRPCError({ code: "FORBIDDEN", message: `You can have up to ${MAX_PROJECTS_PER_ORG} projects.` });
      const uuid = randomUUID();
      const [row] = await ctx.db.insert(botProjects).values({ uuid, orgId: project.orgId, ownerId: ctx.user.id, name: input.name, entrypoint: project.entrypoint, copyOf: project.copyOf ?? project.id }).returning();
      files(() => copyCode(project.uuid, uuid));
      const secrets = await ctx.db.select().from(projectSecrets).where(eq(projectSecrets.projectId, project.id));
      for (const sec of secrets.filter((x) => !ROOM_SECRETS.has(x.key))) {
        await ctx.db.insert(projectSecrets).values({ projectId: row!.id, key: sec.key, valueVault: sec.valueVault });
      }
      await saveSecret(ctx.db, row!.id, "HIGHRISE_ROOM_ID", input.roomId);
      await saveSecret(ctx.db, row!.id, "HIGHRISE_BOT_TOKEN", input.botToken);
      await addToThread(ctx.db, `project:${row!.id}`, row!.id, "assistant", "text", `This is a copy of ${project.name} for another room. It has the same code and secrets, its own room and bot token, and its own data. Changes made here can go to every copy from the Settings tab (Copies).`);
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.copy", resourceType: "project", resourceId: uuid, afterState: { from: project.uuid } });
      return { id: uuid };
    }),

  /** Step 30: sends this bot's code to its other copies (their data and secrets stay); running ones restart. */
  sendToCopies: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const root = project.copyOf ?? project.id;
    const others = (await ctx.db.select().from(botProjects).where(and(eq(botProjects.orgId, project.orgId), or(eq(botProjects.id, root), eq(botProjects.copyOf, root)))))
      .filter((b) => b.id !== project.id);
    if (!others.length) throw new TRPCError({ code: "BAD_REQUEST", message: "This bot has no copies." });
    for (const other of others) {
      files(() => snapshotUnlessRecent(other.uuid, `Before getting ${project.name}'s code`, 0));
      files(() => copyCode(project.uuid, other.uuid));
      await ctx.db.update(botProjects).set({ entrypoint: project.entrypoint, updatedAt: new Date() }).where(eq(botProjects.id, other.id));
      await noteOwnerEdit(ctx.db, other.id, `The owner sent ${project.name}'s code to this copy. Files you read before may have changed: read them again.`);
      if (other.desiredState === "running") await control(other.uuid, "restart").catch(() => undefined);
      reportAfterUpload(other.uuid);
    }
    return { sent: others.length };
  }),

  /** Step 28: the live room panel — the chat since the bot started, and (look) who's in the room and the saved spots. */
  room: permittedProc("bots:read").input(projectId.extend({ look: z.boolean().optional() })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return askRunner<RoomAnswer>(project.uuid, "room", { op: input.look ? "look" : "feed" }, 20_000);
  }),

  /** Step 32: the Discord panel — invite link, portal settings, sync status, servers, and command stats. */
  discord: permittedProc("bots:read").input(projectId.extend({ days: z.number().int().min(1).max(90).default(7) })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const [panel, stats] = await Promise.all([askRunner<DiscordAnswer>(project.uuid, "discord", { op: "state" }, 20_000), discordCommandStats(ctx.db, project.id, input.days)]);
    return { ...panel, stats };
  }),

  /** Step 32: copy the bot's commands to its test server (DISCORD_GUILD_ID) and sync them there, so they show at once. */
  discordSync: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const limit = await checkRateLimit(getRedis(), String(ctx.user.id), { windowMs: 60_000, maxHits: 4, keyPrefix: "rl:discord-sync" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Discord limits how often commands can be updated — wait a minute." });
    const r = await askRunner<DiscordAnswer>(project.uuid, "discord", { op: "sync" }, 25_000);
    if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg ?? "Couldn't update the commands." });
    return r;
  }),

  /** Step 28: say, whisper, emote or walk — the bot does it in the real room. */
  roomAct: permittedProc("bots:update")
    .input(projectId.extend({
      op: z.enum(["say", "whisper", "emote", "walk"]),
      text: z.string().max(500).optional(), user: z.string().max(64).optional(),
      emote: z.string().max(60).optional(), spot: z.string().max(31).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const limit = await checkRateLimit(getRedis(), String(ctx.user.id), { windowMs: 60_000, maxHits: 30, keyPrefix: "rl:room-act" });
      if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "That's a lot at once — wait a few seconds." });
      const { id: _id, ...cmd } = input;
      const r = await askRunner<RoomAnswer>(project.uuid, "room", cmd, 20_000);
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg ?? "The bot couldn't do that." });
      return r;
    }),

  /** Settings → AI's Test button: one tiny request to each model (keys stay on the server). */
  aiTest: adminProc.mutation(async ({ ctx }) => {
    const limit = await checkRateLimit(getRedis(), String(ctx.user.id), { windowMs: 3_600_000, maxHits: 10, keyPrefix: "rl:ai-test" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `The AIs were tested many times this hour — try again in ${Math.ceil((limit.retryAfter ?? 60) / 60)} min.` });
    return askRunner<{ results: { id: string; label: string; ok: boolean; ms: number; error?: string }[] }>("__ai__", "aitest", {}, 30_000);
  }),

  /**
   * Kojy's work log for this bot, newest first: each request, how it ended,
   * the files it changed and its result. Kept when the chat is cleared.
   */
  workLog: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select().from(schema.agentWorkLog)
      .where(eq(schema.agentWorkLog.thread, `project:${project.id}`))
      .orderBy(desc(schema.agentWorkLog.updatedAt)).limit(50);
    return rows.map((r) => ({
      id: r.id, request: r.request, status: r.status, summary: r.summary, files: r.files,
      steps: r.actions.length, failed: r.failed, startedAt: r.startedAt, updatedAt: r.updatedAt,
    }));
  }),

  /**
   * The bot's problems, most recently seen first: every crash and error kept
   * by kind, what Kojy is doing about it (state) and why (note). Written by
   * the runner (see apps/runner/src/incidents.ts).
   */
  incidents: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select().from(schema.botIncidents)
      .where(eq(schema.botIncidents.projectId, project.id))
      .orderBy(desc(schema.botIncidents.lastSeenAt)).limit(50);
    return rows.map((r) => ({
      id: r.id, category: r.category, phase: r.phase, fatal: r.fatal, state: r.state, note: r.note, summary: r.summary, example: r.example,
      count: r.count, firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt, attempts: r.attempts, retryAt: r.retryAt, watchUntil: r.watchUntil,
      timeline: (r.data?.timeline ?? []).slice(-8),
    }));
  }),

  /** Step 22: the owner's last request again, answered by an AI from another provider than last time. */
  chatRetry: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    if (project.agentState === "working") throw new TRPCError({ code: "CONFLICT", message: "Kojy is still working on it." });
    const thread = `project:${project.id}`;
    const recent = await ctx.db.select().from(projectMessages).where(eq(projectMessages.thread, thread)).orderBy(desc(projectMessages.id)).limit(200);
    const ownerAt = recent.findIndex((r) => r.role === "user" && r.kind === "text");
    const owner = recent[ownerAt];
    if (!owner) throw new TRPCError({ code: "NOT_FOUND", message: "There's no request to try again." });
    const answer = recent.slice(0, ownerAt).find((r) => r.role === "assistant" && r.kind === "text" && r.content.trim());
    const provider = (answer?.data as { ai?: { provider?: string } } | null)?.ai?.provider;
    const data: Record<string, unknown> = owner.data ?? {};
    await ctx.db.insert(projectMessages).values({ thread, projectId: project.id, role: "user", kind: "text", content: owner.content, data: { ...data, ...(provider ? { retry: { avoid: provider } } : {}) } });
    await control(project.uuid, "agent");
    return { success: true };
  }),

  /** Step 22: find words in this bot's chat (the newest 30 matches). */
  chatSearch: permittedProc("bots:read").input(projectId.extend({ q: z.string().trim().min(2).max(100) })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const like = `%${input.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await ctx.db.select({ id: projectMessages.id, role: projectMessages.role, content: projectMessages.content, createdAt: projectMessages.createdAt })
      .from(projectMessages)
      .where(and(eq(projectMessages.projectId, project.id), eq(projectMessages.kind, "text"), inArray(projectMessages.role, ["user", "assistant"]), ilike(projectMessages.content, like)))
      .orderBy(desc(projectMessages.id)).limit(30);
    const lower = input.q.toLowerCase();
    return rows.map((r) => {
      const at = r.content.toLowerCase().indexOf(lower);
      const from = Math.max(0, at - 60);
      return { id: r.id, role: r.role, createdAt: r.createdAt, snippet: `${from > 0 ? "…" : ""}${r.content.slice(from, from + 200).replace(/\s+/g, " ")}${from + 200 < r.content.length ? "…" : ""}` };
    });
  }),

  /** Step 22: what Kojy keeps in mind about this bot (its notes, and the ones for every bot), to read and correct. */
  memories: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const m = schema.agentMemories;
    return ctx.db.select({ id: m.id, content: m.content, source: m.source, pinned: m.pinned, projectId: m.projectId, createdAt: m.createdAt }).from(m)
      .where(and(eq(m.orgId, project.orgId), or(eq(m.projectId, project.id), isNull(m.projectId)))).orderBy(asc(m.id));
  }),
  memorySave: permittedProc("bots:update").input(projectId.extend({ memoryId: z.number().int().optional(), content: z.string().trim().min(3).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const m = schema.agentMemories;
      if (input.memoryId === undefined) {
        // Written by the owner: kept (pinned) and trusted over Kojy's own notes.
        await ctx.db.insert(m).values({ orgId: project.orgId, projectId: project.id, content: input.content, source: "owner", pinned: true });
      } else {
        const done = await ctx.db.update(m).set({ content: input.content, source: "owner", pinned: true })
          .where(and(eq(m.id, input.memoryId), eq(m.orgId, project.orgId), or(eq(m.projectId, project.id), isNull(m.projectId)))).returning({ id: m.id });
        if (!done.length) throw new TRPCError({ code: "NOT_FOUND", message: "That note is gone." });
      }
      return { success: true };
    }),
  memoryDelete: permittedProc("bots:update").input(projectId.extend({ memoryId: z.number().int() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const m = schema.agentMemories;
    await ctx.db.delete(m).where(and(eq(m.id, input.memoryId), eq(m.orgId, project.orgId), or(eq(m.projectId, project.id), isNull(m.projectId))));
    return { success: true };
  }),

  /** Step 22: two sentences from Kojy about a console error, without starting a task. */
  explainError: permittedProc("bots:read").input(projectId.extend({ text: z.string().trim().min(3).max(4000) })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const limit = await checkRateLimit(getRedis(), String(project.id), { windowMs: 3_600_000, maxHits: 30, keyPrefix: "rl:project:explain" });
    if (!limit.allowed) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Kojy explained many errors this hour — try again in a few minutes." });
    const r = await askRunner<{ text?: string; error?: string }>(project.uuid, "explain", { text: input.text }, 60_000);
    if (!r.text) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: r.error ?? "Kojy couldn't explain it right now." });
    return { text: r.text };
  }),

  chatStop: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await control(project.uuid, "agent_stop");
    return { success: true };
  }),

  /** Starts a fresh conversation (what the AI learned is kept). */
  chatClear: permittedProc("bots:update").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    if (project.agentState === "working") throw new TRPCError({ code: "CONFLICT", message: "Stop the AI first." });
    await ctx.db.delete(projectMessages).where(eq(projectMessages.thread, `project:${project.id}`));
    await ctx.db.update(botProjects).set({ agentState: "idle" }).where(eq(botProjects.id, project.id));
    return { success: true };
  }),

  setDailyCheckup: permittedProc("bots:update").input(projectId.extend({ dailyCheckup: z.boolean() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    // Switching it on runs the first check-up within the hour.
    await ctx.db.update(botProjects).set({ dailyCheckup: input.dailyCheckup, ...(input.dailyCheckup ? { lastCheckupAt: null } : {}) }).where(eq(botProjects.id, project.id));
    return { success: true };
  }),

  setAutoFix: permittedProc("bots:update").input(projectId.extend({ autoFix: z.boolean() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.update(botProjects).set({ autoFix: input.autoFix }).where(eq(botProjects.id, project.id));
    return { success: true };
  }),

  /** Code versions saved before each AI change. */
  snapshots: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => listSnapshots(project.uuid));
  }),

  /** Fake-room tests Kojy saved for this bot (re-run after changes). */
  roomTests: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    const rows = await ctx.db.select().from(schema.roomTests).where(eq(schema.roomTests.projectId, project.id)).orderBy(asc(schema.roomTests.id));
    return (rows as (typeof schema.roomTests.$inferSelect)[]).map((t) => ({
      id: t.id, name: t.name, events: t.events.length, expect: t.expect, moderator: t.moderator, lastResult: t.lastResult, lastRunAt: t.lastRunAt,
    }));
  }),

  deleteRoomTest: permittedProc("bots:update").input(projectId.extend({ testId: z.number().int() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.delete(schema.roomTests).where(and(eq(schema.roomTests.id, input.testId), eq(schema.roomTests.projectId, project.id)));
    return { success: true };
  }),

  /** What restoring a snapshot would change (shown before the owner confirms). */
  snapshotDiff: permittedProc("bots:read").input(projectId.extend({ snapshotId: z.string().regex(/^\d+$/), against: z.string().regex(/^\d+$/).optional() }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      // Step 39: compare any two saved versions (against = the newer one), or one with the code now.
      return files(() => compareSnapshot(project.uuid, input.snapshotId, 30, input.against));
    }),

  restoreSnapshot: permittedProc("bots:update").input(projectId.extend({ snapshotId: z.string().regex(/^\d+$/) }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      if (project.agentState === "working") throw new TRPCError({ code: "CONFLICT", message: "Stop the AI first." });
      await zipThrottle(ctx.user.id);
      const count = files(() => restoreSnapshot(project.uuid, input.snapshotId));
      const when = new Date(Number(input.snapshotId)).toISOString().replace("T", " ").slice(0, 16);
      await ctx.db.insert(projectMessages).values({
        thread: `project:${project.id}`, projectId: project.id, role: "user", kind: "event",
        content: `The owner undid code changes: the code is back to how it was at ${when} UTC (${count} file${count === 1 ? "" : "s"} changed back). Restart the bot to use it.`,
      });
      return { success: true, files: count };
    }),

  // ── where it runs ──────────────────────────────────────────────────────────

  /**
   * Moves the bot: back to KojyAI's own server (hostId null), or onto a
   * server of a connected bot host — an existing Python server, or "new" for
   * a free one. With no free server left, a bot running here keeps running
   * here and KojyAI makes the server and moves it once the host has room.
   * The runner stops the bot where it was (copying a host's data/ files back)
   * and starts it in the new place if it was running.
   */
  setHost: permittedProc("bots:deploy")
    .input(projectId.extend({
      hostId: z.number().int().positive().nullable(),
      // A server's identifier, or "new" for a free one.
      server: z.string().regex(/^(new|[A-Za-z0-9-]{4,64})$/).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      const from = placement(project);
      if (input.hostId === null) {
        if (!project.hostId) return { moved: "kojyai" as const, waiting: false, message: "The bot already runs on KojyAI." };
        await ctx.db.update(botProjects).set({ hostId: null, hostServer: null, hostSync: null }).where(eq(botProjects.id, project.id));
        if (from) await control(project.uuid, "rehost", { from });
        await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.move", resourceType: "project", resourceId: project.uuid, afterState: { to: "kojyai" } });
        return { moved: "kojyai" as const, waiting: false, message: from ? "Moving the bot back to KojyAI; its data is copied back from the host." : "The bot stays on KojyAI." };
      }
      if (!input.server) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a server, or make a free one." });
      const { host, provider, client } = await loadHost(ctx, input.hostId);
      let server = input.server;
      try {
        if (server === "new") {
          if (!provider.freeServers) throw new TRPCError({ code: "BAD_REQUEST", message: `${provider.label} doesn't make free servers through KojyAI. Pick one of your servers.` });
          try {
            server = (await client.createFreeServer({ name: project.name.slice(0, 60), description: "Highrise bot run by KojyAI", runtime: "python" })).id;
          } catch (err) {
            const full = err instanceof HostApiError && (err.status === 503 || err.status === 409);
            if (!full) throw err;
            if (from) throw new TRPCError({ code: "CONFLICT", message: `${provider.label} has no free servers right now (${err.message}) Try again later.` });
            await ctx.db.update(botProjects).set({ hostId: host.id, hostServer: null, hostSync: null }).where(eq(botProjects.id, project.id));
            return {
              moved: "waiting" as const, waiting: true,
              message: `${provider.label} has no free servers right now. The bot keeps running on KojyAI; KojyAI checks every 30 minutes, makes the server as soon as there's room and moves the bot there.`,
            };
          }
        } else {
          const found = await client.getServer(server);
          if (!/python/i.test(found.dockerImage)) throw new TRPCError({ code: "BAD_REQUEST", message: `That server runs ${found.dockerImage || "something else"}, not Python. Pick a Python server.` });
          if (found.suspended) throw new TRPCError({ code: "BAD_REQUEST", message: "That server is suspended by the host." });
          server = found.id;
        }
      } catch (err) {
        throw hostError(err);
      }
      if (from && from.hostId === host.id && from.server === server) return { moved: "host" as const, waiting: false, message: "The bot already runs there." };
      const [other] = await ctx.db.select({ name: botProjects.name }).from(botProjects)
        .where(and(eq(botProjects.hostId, host.id), eq(botProjects.hostServer, server))).limit(1);
      if (other) throw new TRPCError({ code: "CONFLICT", message: `${other.name} already runs on that server.` });
      await ctx.db.update(botProjects).set({ hostId: host.id, hostServer: server, hostSync: null }).where(eq(botProjects.id, project.id));
      await control(project.uuid, "rehost", { from });
      await emitAuditLog(ctx.db, { orgId: project.orgId, actorId: ctx.user.id, actorType: "user", action: "project.move", resourceType: "project", resourceId: project.uuid, afterState: { to: provider.id, server } });
      return {
        moved: "host" as const, waiting: false, server,
        message: project.desiredState === "running"
          ? `Moving the bot to ${provider.label} (server ${server}). The first start there installs its packages, which takes a minute or two.`
          : `The bot will run on ${provider.label} (server ${server}) the next time you start it.`,
      };
    }),

  // ── run control ────────────────────────────────────────────────────────────

  start: permittedProc("bots:start").input(projectId.extend({ checkSecrets: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    notTakenDown(project);
    if (!project.entrypoint) throw new TRPCError({ code: "BAD_REQUEST", message: "Set the bot entrypoint (module.path:ClassName) first." });
    // Step 39: a needed secret missing: the owner gets the secrets form, not a crash loop (the website's Run asks for this check).
    if (input.checkSecrets) {
      const missing = await neededSecrets(ctx, project);
      if (missing.length) return { success: false, missingSecrets: missing };
    }
    const running = await ctx.db.select({ id: botProjects.id }).from(botProjects)
      .where(and(eq(botProjects.orgId, project.orgId), eq(botProjects.desiredState, "running"), ne(botProjects.id, project.id)));
    checkRunningBots(ctx.user, running.length);
    await ctx.db.update(botProjects).set({ desiredState: "running", restartCount: 0, statusMessage: "Queued" }).where(eq(botProjects.id, project.id));
    await control(project.uuid, "start");
    return { success: true };
  }),

  stop: permittedProc("bots:stop").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await ctx.db.update(botProjects).set({ desiredState: "stopped" }).where(eq(botProjects.id, project.id));
    await control(project.uuid, "stop");
    return { success: true };
  }),

  restart: permittedProc("bots:start").input(projectId).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    notTakenDown(project);
    if (!project.entrypoint) throw new TRPCError({ code: "BAD_REQUEST", message: "Set the bot entrypoint (module.path:ClassName) first." });
    await ctx.db.update(botProjects).set({ desiredState: "running", restartCount: 0 }).where(eq(botProjects.id, project.id));
    await control(project.uuid, "restart");
    return { success: true };
  }),

  /** Types a line into the bot's console (its stdin). */
  sendInput: permittedProc("bots:update").input(projectId.extend({ text: z.string().max(2000) })).mutation(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    await control(project.uuid, "stdin", { text: input.text });
    return { success: true };
  }),

  // ── bot data (read-only) ───────────────────────────────────────────────────

  dataSources: permittedProc("bots:read").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => listDatabases(project.uuid));
  }),

  dataTables: permittedProc("bots:read").input(projectId.extend({ db: relPath })).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return files(() => describeDatabase(project.uuid, input.db));
  }),

  dataRows: permittedProc("bots:read")
    .input(projectId.extend({
      db: relPath, table: z.string().min(1).max(200),
      offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(200).default(50),
      search: z.string().max(200).optional(),
    }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      return files(() => readTable(project.uuid, input.db, input.table, input.offset, input.limit, input.search?.trim() || undefined));
    }),

  /** Console output after `cursor` (a byte offset from the previous call). Poll it. */
  /** Step 37: search the whole kept log (not only what the console shows). */
  searchLogs: permittedProc("bots:read_logs")
    .input(projectId.extend({ q: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(2000).default(500) }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      return searchLogs(project.uuid, input.q, input.limit);
    }),

  /** Step 37: the whole kept log as text, for downloading. */
  logText: permittedProc("bots:read_logs").input(projectId).query(async ({ ctx, input }) => {
    const project = await loadProject(ctx, input.id);
    return { text: allLogs(project.uuid).map((l) => `${new Date(l.ts).toISOString()} [${l.stream}] ${l.line}`).join("\n") };
  }),

  getLogs: permittedProc("bots:read_logs")
    .input(projectId.extend({ cursor: z.number().int().min(0).optional() }))
    .query(async ({ ctx, input }) => {
      const project = await loadProject(ctx, input.id);
      return { ...readLogs(project.uuid, input.cursor), status: project.status, statusMessage: project.statusMessage, desiredState: project.desiredState };
    }),
});
