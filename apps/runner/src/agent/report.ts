/**
 * The report card (step 15): every check Kojy has, run together and turned
 * into one card of ✅ / ⚠ / ❌ lines: packages, code (and every cog),
 * the Discord setup, secrets, every command, unfinished parts, health.
 * It reuses Kojy's own tools (check_code, find_env_vars, test_secrets,
 * test_commands) so the card and Kojy never disagree.
 *
 * Each card is kept (bot_reports): the newest is the Checks tab, the one
 * before tells what was fixed or broke since.
 * OWNERSHIP: apps/runner/src/agent
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, asc, count, desc, eq, gte, lt, notInArray } from "drizzle-orm";
import { botActivity, botIncidents, botProjects, botReports, projectMessages } from "@kojyai/db/schema";
import {
  codeFingerprint, finishReport, isStartCommand, kojyReds, listFiles, makeSection, projectDir,
  type BotCommands, type BotReport, type CommandTestReport, type ReportLine, type ReportSection, type ReportTrigger,
} from "@kojyai/shared/projects";
import { VENVS_DIR, INSTALL_CHECK_FILE } from "../supervisor.js";
import type { InstallCheck } from "../baseRequirements.js";
import { createLogger } from "../logger.js";
import { testAllCommands } from "./commandTests.js";
import { diagnoseDiscord, type CodeFile, type DiscordDiagnosis } from "./discord.js";
import { helpOnlyCommands, missingFromHelp, unreadSettings } from "./halfBuilt.js";
import { packageVulns, safeVersion, type PackageVulns } from "./pkgSecurity.js";
import { listCommands } from "./commands.js";
import { aboutMarkdown, writeAbout } from "./about.js";
import { projectMap } from "./projectMap.js";
import { processTree, rssOf } from "./perfTools.js";
import { discordSecrets, loadSecrets, projectCodeFiles, type ToolContext, type ToolResult } from "./tools.js";

const log = createLogger("report");

export type RunToolFn = (name: string, args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;

/** Cards kept per bot (the history). */
const KEEP = 30;
/** A card still "running" after this long was cut off (the runner restarted). */
export const REPORT_STALE_MS = 15 * 60_000;
const MAX_LINES = 25;

const clipText = (t: string, n = 220) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

// ── sections from the tools' answers (pure, tested) ──────────────────────────

/** "- games.py:20: text" → where + text. */
function problemLine(raw: string, mark: ReportLine["mark"]): ReportLine {
  const body = raw.replace(/^\s*-\s*/, "");
  const m = /^([\w./-]+\.py(?::\d+)?)(?::| —| -)\s*(.*)$/.exec(body);
  return m ? { mark, text: clipText(m[2]!), where: m[1]!, fixBy: "kojy" } : { mark, text: clipText(body), fixBy: "kojy" };
}

/** Packages and Code, from check_code's answer and the last install's check (pip check, imports that fail). */
export function codeSections(check: ToolResult, install: InstallCheck | null, requirements: number): { packages: ReportSection; code: ReportSection } {
  const pkgLines: ReportLine[] = [];
  const installFailed = /packages didn't install/.test(check.summary);
  if (installFailed) {
    const pip = check.output.split("\n").filter((l) => /ERROR|error:|No matching distribution|Could not find|conflict/i.test(l)).slice(0, 3);
    pkgLines.push({ mark: "bad", text: clipText(pip.join(" · ") || "requirements.txt didn't install"), where: "requirements.txt", fixBy: "kojy" });
  } else if (install) {
    for (const b of install.broken) pkgLines.push({ mark: "bad", text: clipText(`${b.module} is installed but can't load: ${b.error}`), where: b.where, fixBy: "kojy" });
    for (const c of install.conflicts) pkgLines.push({ mark: "warn", text: clipText(`conflict: ${c}`), where: "requirements.txt", fixBy: "kojy" });
  }
  const pkgSummary = installFailed ? "didn't install"
    : `${requirements} in requirements.txt${install ? (install.conflicts.length || install.broken.length ? "" : ", no conflicts") : ""}`;
  const packages = makeSection("packages", pkgSummary, pkgLines);

  if (installFailed) return { packages, code: makeSection("code", "not checked until the packages install", [], "info") };
  const text = check.output;
  const [main, warnPart = ""] = text.split(/\nWarnings \(/);
  const lines: ReportLine[] = [];
  if (!check.ok) {
    const items = main!.split("\n").filter((l) => /^- /.test(l));
    if (items.length) for (const l of items.slice(0, MAX_LINES)) lines.push(problemLine(l, "bad"));
    else lines.push({ mark: "bad", text: clipText(main!.replace(/\s+/g, " ").trim(), 400), fixBy: "kojy" });
  }
  for (const l of warnPart.split("\n").filter((x) => /^- /.test(x)).slice(0, 10)) lines.push(problemLine(l, "warn"));
  const cogs = /Every cog loads/.test(text) ? "every cog loads" : "";
  const summary = check.ok ? [cogs || "compiles and loads", lines.length ? `${lines.length} warning${lines.length === 1 ? "" : "s"}` : "no sure bugs"].join(", ")
    : clipText(check.summary.replace(/^Code check:\s*/, ""), 80);
  return { packages, code: makeSection("code", summary, lines) };
}

/** The packages section with a line per package that has known security problems. */
export function withVulns(section: ReportSection, v: { checked: boolean; found: PackageVulns[] }): ReportSection {
  if (!v.found.length) return section;
  const lines: ReportLine[] = [...section.lines, ...v.found.slice(0, 8).map((p): ReportLine => {
    const safe = safeVersion(p);
    return { mark: "warn", text: clipText(`${p.name} ${p.version} has ${p.vulns.length} known security problem${p.vulns.length === 1 ? "" : "s"} (${p.vulns.slice(0, 2).map((x) => x.id).join(", ")})${safe ? `: ${safe} or newer is safe` : ""}`), where: "requirements.txt", fixBy: "kojy" };
  })];
  return makeSection("packages", `${section.summary}, ${v.found.length} with security problems`, lines);
}

/** Code doesn't load: trying the commands would only repeat it. */
export const codeBlocksCommands = (check: ToolResult) => /syntax errors|packages didn't install|fails to load|while starting/i.test(check.summary);

/** Secrets: what find_env_vars and test_secrets said. */
export function secretsSection(envVars: string, tested: string | null): ReportSection {
  const lines: ReportLine[] = [];
  for (const l of envVars.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*): MISSING \(used in ([^)]+)\)/.exec(l);
    if (m) lines.push({ mark: "bad", text: `${m[1]} not set`, where: m[2]!, fixBy: "owner" });
  }
  for (const l of (tested ?? "").split("\n")) {
    const m = /^([A-Za-z][\w +]*?): (.+)$/.exec(l.trim());
    if (!m || /^(Tell the owner|Now continue|Discord check)/.test(l)) continue;
    const verdict = m[2]!.split(/\. (?:There's|Tell|Now)/)[0]!;
    const bad = /rejected|missing|not set|couldn't|no answer|invalid|wrong/i.test(verdict);
    lines.push({ mark: bad ? "bad" : "ok", text: clipText(`${m[1]} ${bad ? "— " : ""}${verdict.replace(/^set \(\d+ characters\)$/, "set")}`), ...(bad ? { fixBy: "owner" as const } : {}) });
  }
  const missing = lines.filter((l) => l.mark === "bad").length;
  const ok = lines.filter((l) => l.mark === "ok").length;
  const summary = !lines.length ? "the code reads none" : missing ? `${missing} to fix${ok ? `, ${ok} fine` : ""}` : `${ok} set and working`;
  return makeSection("secrets", summary, lines);
}

/** Discord: the token, intents (code vs the Developer Portal), servers. */
export function discordSection(d: DiscordDiagnosis | null, hasToken: boolean): ReportSection {
  if (!hasToken) return makeSection("discord", "no token yet (see Secrets)", [], "info");
  if (!d) return makeSection("discord", "couldn't ask Discord", [], "info");
  const lines: ReportLine[] = [];
  for (const f of d.codeFixes) lines.push({ mark: "bad", text: clipText(f), fixBy: "kojy" });
  for (const s of d.ownerSteps) lines.push({ mark: "bad", text: clipText(s, 300), fixBy: "owner" });
  if (!d.ok && !lines.length) lines.push({ mark: "warn", text: clipText(d.report.split("\n")[0] ?? "Discord didn't answer") });
  if (d.ok) {
    lines.push({ mark: "ok", text: `token works${d.botName ? ` (${d.botName})` : ""}` });
    if (d.servers) lines.push({ mark: "ok", text: `in ${d.servers.length} server${d.servers.length === 1 ? "" : "s"}` });
  }
  return makeSection("discord", d.ok ? "token, intents and servers are right" : `${lines.filter((l) => l.mark === "bad").length} to fix`, lines);
}

/** Commands: test_commands' verdicts. */
export function commandsSection(r: CommandTestReport): ReportSection {
  if (r.startProblem) return makeSection("commands", "the bot didn't start in the test", [{ mark: "bad", text: clipText(r.startProblem, 400), fixBy: "kojy" }]);
  if (!r.results.length) return makeSection("commands", "no commands found", [], "info");
  const lines: ReportLine[] = [];
  for (const c of r.results) {
    const where = c.file ? `${c.file}${c.line ? `:${c.line}` : ""}` : undefined;
    if (c.verdict === "failed") lines.push({ mark: "bad", text: clipText(`${c.sent} — ${c.problem ?? "failed"}`), ...(where ? { where } : {}), fixBy: "kojy" });
    else if (c.verdict === "no_answer") lines.push({ mark: "warn", text: clipText(`${c.sent} — no answer${c.problem ? ` (${c.problem})` : ""}`), ...(where ? { where } : {}), fixBy: "kojy" });
  }
  const n = r.counts;
  const summary = [`${n.passed} ✅`, n.failed ? `${n.failed} ❌` : "", n.no_answer ? `${n.no_answer} no answer` : "", n.untestable ? `${n.untestable} not testable here` : ""].filter(Boolean).join("  ");
  return makeSection("commands", summary, lines.slice(0, MAX_LINES));
}

/** Unfinished: database tables the code never uses, settings never read, help for commands that don't exist, NotImplementedError, TODOs. */
export function unfinishedSection(files: CodeFile[], commands?: { names: string[]; prefix: string | null }): ReportSection {
  const all = files.map((f) => f.text).join("\n");
  const tables = new Set<string>();
  for (const f of files) for (const m of f.text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(\w+)/gi)) tables.add(m[1]!);
  const unused = [...tables].filter((t) => {
    const uses = (all.match(new RegExp(`\\b${t}\\b`, "g")) ?? []).length;
    const creates = (all.match(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[\`"[]?${t}\\b`, "gi")) ?? []).length;
    return uses <= creates;
  });
  const lines: ReportLine[] = [];
  if (unused.length) lines.push({ mark: "warn", text: `tables never used: ${unused.slice(0, 8).join(", ")}${unused.length > 8 ? ` and ${unused.length - 8} more` : ""}`, fixBy: "kojy" });
  const unread = unreadSettings(files);
  if (unread.length) lines.push({ mark: "warn", text: `settings never read: ${unread.slice(0, 8).join(", ")}${unread.length > 8 ? ` and ${unread.length - 8} more` : ""}`, fixBy: "kojy" });
  const helpOnly = commands ? helpOnlyCommands(files, commands.names, commands.prefix) : [];
  if (helpOnly.length) lines.push({ mark: "warn", text: `the help lists commands the bot doesn't have: ${helpOnly.slice(0, 8).join(", ")}`, fixBy: "kojy" });
  const unlisted = commands ? missingFromHelp(files, commands.names, commands.prefix) : [];
  if (unlisted.length) lines.push({ mark: "warn", text: `the help leaves out: ${unlisted.slice(0, 8).join(", ")}${unlisted.length > 8 ? ` and ${unlisted.length - 8} more` : ""}`, fixBy: "kojy" });
  for (const f of files) {
    f.text.split("\n").forEach((l, i) => {
      if (/^\s*raise NotImplementedError\b/.test(l) && lines.length < 10) lines.push({ mark: "warn", text: "left unfinished (raise NotImplementedError)", where: `${f.path}:${i + 1}`, fixBy: "kojy" });
    });
  }
  const todos = (all.match(/#\s*(TODO|FIXME)\b/g) ?? []).length;
  if (todos) lines.push({ mark: "info", text: `${todos} TODO/FIXME note${todos === 1 ? "" : "s"} in the code` });
  const warn = lines.filter((l) => l.mark === "warn").length;
  return makeSection("unfinished", warn ? `${warn} thing${warn === 1 ? "" : "s"} left half-done` : "nothing left half-done", lines);
}

export interface HealthInfo { running: boolean; here: boolean; upMs?: number; crashes24h: number; memoryMb?: number; openProblems: number }

export function healthSection(h: HealthInfo): ReportSection {
  const lines: ReportLine[] = [];
  if (h.crashes24h) lines.push({ mark: "warn", text: `${h.crashes24h} crash${h.crashes24h === 1 ? "" : "es"} in the last 24 hours`, fixBy: "kojy" });
  if (h.openProblems) lines.push({ mark: "warn", text: `${h.openProblems} open problem${h.openProblems === 1 ? "" : "s"} (see Problems)`, fixBy: "kojy" });
  if (h.memoryMb !== undefined && h.memoryMb > 400) lines.push({ mark: "warn", text: `uses ${h.memoryMb} MB of memory`, fixBy: "kojy" });
  const parts = [
    !h.running ? "not running" : h.upMs !== undefined ? `up ${upText(h.upMs)}` : h.here ? "running" : "running on a bot host",
    `${h.crashes24h} crash${h.crashes24h === 1 ? "" : "es"} today`,
    h.memoryMb !== undefined ? `${h.memoryMb} MB memory` : "",
  ].filter(Boolean);
  return makeSection("health", parts.join(" · "), lines, lines.length ? undefined : h.running ? "ok" : "info");
}

function upText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${Math.max(min, 1)} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  return `${Math.floor(h / 24)} days`;
}

// ── building one card ────────────────────────────────────────────────────────

export function platformOf(entrypoint: string | null, files: CodeFile[]): BotReport["platform"] {
  if (entrypoint && !isStartCommand(entrypoint)) return "highrise";
  if (files.some((f) => /^\s*(import discord|from discord\b)/m.test(f.text))) return "discord";
  if (files.some((f) => /^\s*(import telegram|from telegram\b|from aiogram\b|import telebot)/m.test(f.text))) return "telegram";
  if (files.some((f) => /^\s*from highrise\b/m.test(f.text))) return "highrise";
  return "other";
}

function readInstallCheck(uuid: string): InstallCheck | null {
  const file = path.join(VENVS_DIR, uuid, INSTALL_CHECK_FILE);
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as InstallCheck : null; } catch { return null; }
}

function requirementCount(uuid: string): number {
  try {
    return readFileSync(path.join(projectDir(uuid), "requirements.txt"), "utf8").split("\n").filter((l) => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith("-")).length;
  } catch { return 0; }
}

/** A section that broke while checking says so instead of stopping the card. */
async function safely(id: ReportSection["id"], f: () => Promise<ReportSection>): Promise<ReportSection> {
  try { return await f(); } catch (err) {
    log.warn({ err, id }, "A report section failed");
    return makeSection(id, `couldn't check (${clipText((err as Error).message, 100)})`, [], "info");
  }
}

const DISCORD_SECRET = /^(?:DISCORD(?:_BOT)?_TOKEN|(?:DISCORD_)?(?:GUILD|SERVER)_ID)$/;

/** Runs every check and returns the card (not saved; see runReport). */
export async function buildReport(ctx: ToolContext, trigger: ReportTrigger, runTool: RunToolFn, previous: BotReport | null): Promise<BotReport> {
  const started = Date.now();
  const uuid = ctx.project.uuid;
  const files = projectCodeFiles(uuid);
  const platform = platformOf(ctx.project.entrypoint, files);
  const secrets = await loadSecrets(ctx.db, ctx.project.id);
  const { token, guildId } = discordSecrets(secrets);

  let envOutput = "";
  // check_code installs the packages first: the commands wait for it; the rest runs alongside.
  const code = runTool("check_code", {}, ctx);
  const secretsP = safely("secrets", async () => {
    const env = await runTool("find_env_vars", {}, ctx);
    envOutput = env.output;
    const used = [...env.output.matchAll(/^([A-Z][A-Z0-9_]*): set\b/gm)].map((m) => m[1]!)
      .filter((n) => !(platform === "discord" && DISCORD_SECRET.test(n)));
    const tested = used.length ? await runTool("test_secrets", { names: used }, ctx) : null;
    return secretsSection(env.output, tested?.output ?? null);
  });
  const discordP = platform === "discord"
    ? safely("discord", async () => discordSection(token ? await diagnoseDiscord({ token, guildId, files }) : null, !!token))
    : null;
  const healthP = safely("health", () => health(ctx));
  const listed = await listCommands(ctx.project).catch(() => null);
  const unfinished = unfinishedSection(files, listed ? { names: listed.commands.map((c) => c.name), prefix: listed.prefix } : undefined);

  let codeResult: ToolResult;
  try { codeResult = await code; } catch (err) { codeResult = { ok: false, output: (err as Error).message, summary: "Code check: couldn't run" }; }
  const { packages: pkgSection, code: codeSec } = codeSections(codeResult, readInstallCheck(uuid), requirementCount(uuid));
  // Step 25: known security problems in the installed versions, with the safe version.
  const packages = withVulns(pkgSection, await packageVulns(path.join(VENVS_DIR, uuid)).catch(() => ({ checked: false, found: [] })));
  const commands = codeBlocksCommands(codeResult)
    ? makeSection("commands", "not tried until the code loads", [], "info")
    : platform === "other" ? makeSection("commands", "no bot commands to try", [], "info")
    : await safely("commands", async () => commandsSection(await testAllCommands(ctx)));

  const sections = [packages, codeSec, ...(discordP ? [await discordP] : []), await secretsP, commands, unfinished, await healthP];
  // Step 26: the About page (README.md) from the same facts.
  await refreshAbout(ctx, platform, files, listed, envOutput).catch((err: unknown) => log.warn({ err, uuid }, "Could not update README.md"));
  return finishReport({ at: Date.now(), ms: Date.now() - started, trigger, platform, sections, code: codeStamp(uuid) }, previous);
}

async function refreshAbout(ctx: ToolContext, platform: BotReport["platform"], files: CodeFile[], commands: BotCommands | null, envOutput: string): Promise<void> {
  const [first] = await ctx.db.select({ content: projectMessages.content }).from(projectMessages)
    .where(and(eq(projectMessages.thread, `project:${ctx.project.id}`), eq(projectMessages.role, "user"), eq(projectMessages.kind, "text")))
    .orderBy(asc(projectMessages.id)).limit(1);
  const firstRequest = first?.content && !/^SCRIPT\b/.test(first.content) ? first.content : null;
  const dataFiles = listFiles(ctx.project.uuid).filter((f) => !f.isDir && /^data\//.test(f.path)).map((f) => f.path);
  const name = (await ctx.db.select({ name: botProjects.name }).from(botProjects).where(eq(botProjects.id, ctx.project.id)).limit(1))[0]?.name ?? "Bot";
  writeAbout(projectDir(ctx.project.uuid), aboutMarkdown({ name, entrypoint: ctx.project.entrypoint, platform, firstRequest, files, commands, envOutput, dataFiles, map: projectMap(ctx.project.uuid) }));
}

async function health(ctx: ToolContext): Promise<ReportSection> {
  const uuid = ctx.project.uuid;
  const running = ctx.supervisor.isRunning(uuid);
  const pid = ctx.supervisor.pidOf?.(uuid);
  const startedAt = ctx.supervisor.startedAtOf?.(uuid);
  const since = new Date(Date.now() - 86_400_000);
  const [crashes] = await ctx.db.select({ n: count() }).from(botActivity)
    .where(and(eq(botActivity.source, "project"), eq(botActivity.sourceId, ctx.project.id), eq(botActivity.kind, "crash"), gte(botActivity.createdAt, since)));
  const [open] = await ctx.db.select({ n: count() }).from(botIncidents)
    .where(and(eq(botIncidents.projectId, ctx.project.id), notInArray(botIncidents.state, ["fixed", "ignored"])));
  let memoryMb: number | undefined;
  if (pid && existsSync(`/proc/${pid}`)) { try { memoryMb = Math.round(rssOf(processTree(pid)) / 1048576); } catch { /* gone */ } }
  return healthSection({
    running, here: !!pid, crashes24h: Number(crashes?.n ?? 0), openProblems: Number(open?.n ?? 0),
    ...(startedAt && running ? { upMs: Date.now() - startedAt } : {}),
    ...(memoryMb !== undefined ? { memoryMb } : {}),
  });
}

/** The bot's code as one short hash (what a card was made for). */
export function codeStamp(uuid: string): string {
  return createHash("sha1").update(JSON.stringify(codeFingerprint(uuid))).digest("hex").slice(0, 16);
}

/** Said to Kojy when the card after its changes has red lines it can fix. */
export function gateNote(report: BotReport): string | null {
  const reds = kojyReds(report);
  if (!reds.length) return null;
  return "[app] KojyAI ran the report card on your changes (the owner sees it) and it has red lines you can fix:\n" +
    reds.slice(0, 15).map((r) => `- ${r}`).join("\n") +
    "\nFix each one now with the tools and test it. If one isn't caused by this request and is risky to change, or needs the owner, don't change it: say so in your answer and ask. Then give your final short summary.";
}

// ── saving, history ──────────────────────────────────────────────────────────

/** The newest finished card of a bot (null when it has none). */
export async function latestReport(ctx: Pick<ToolContext, "db">, projectId: number): Promise<{ id: number; report: BotReport } | null> {
  const [row] = await ctx.db.select({ id: botReports.id, data: botReports.data }).from(botReports)
    .where(and(eq(botReports.projectId, projectId), eq(botReports.status, "done"))).orderBy(desc(botReports.id)).limit(1);
  return row?.data ? { id: row.id, report: row.data as unknown as BotReport } : null;
}

/** One card per bot at a time: a second ask while it runs waits for the same card. */
const inFlight = new Map<string, Promise<{ id: number; report: BotReport }>>();

export function reportRunning(uuid: string): boolean {
  return inFlight.has(uuid);
}

/** Builds the card, keeps it (and the last KEEP before it), and returns it. */
export function runReport(ctx: ToolContext, trigger: ReportTrigger, runTool: RunToolFn): Promise<{ id: number; report: BotReport }> {
  const uuid = ctx.project.uuid;
  const running = inFlight.get(uuid);
  if (running) return running;
  const p = (async () => {
    const previous = await latestReport(ctx, ctx.project.id);
    const [row] = await ctx.db.insert(botReports).values({ projectId: ctx.project.id, trigger, status: "running" }).returning({ id: botReports.id });
    const id = row!.id;
    try {
      const report = await buildReport(ctx, trigger, runTool, previous?.report ?? null);
      await ctx.db.update(botReports).set({ status: "done", reds: report.reds, warns: report.warns, data: report as unknown as Record<string, unknown>, finishedAt: new Date() })
        .where(eq(botReports.id, id));
      // History: the newest KEEP cards.
      const old = await ctx.db.select({ id: botReports.id }).from(botReports).where(eq(botReports.projectId, ctx.project.id)).orderBy(desc(botReports.id)).offset(KEEP).limit(1);
      if (old[0]) await ctx.db.delete(botReports).where(and(eq(botReports.projectId, ctx.project.id), lt(botReports.id, old[0].id + 1)));
      return { id, report };
    } catch (err) {
      await ctx.db.update(botReports).set({ status: "failed", error: clipText((err as Error).message, 380), finishedAt: new Date() }).where(eq(botReports.id, id)).catch(() => undefined);
      throw err;
    }
  })().finally(() => inFlight.delete(uuid));
  inFlight.set(uuid, p);
  return p;
}
