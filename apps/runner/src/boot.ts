/**
 * KojyAI runner — hosts the owners' Python Highrise bots.
 * OWNERSHIP: apps/runner
 *
 * The API writes project files and publishes signed control messages on
 * `project_control:<uuid>`; this service runs each bot as its own process
 * (see supervisor.ts). Kept separate from the API so restarting or updating
 * the website never drops bots, and a misbehaving bot can't take the API down.
 */

import "./env.js";
import os from "node:os";
import { Redis } from "ioredis";
import { createDb, readAppKey, runMigrations } from "@kojyai/db";
import { EMAIL_SETTINGS_KEY, watchStoredEmail } from "@kojyai/shared/email";
import { resolveRedisTls } from "@kojyai/shared/redis";
import { verifyBotControlMessage } from "@kojyai/shared/crypto";
import { createLogger } from "./logger.js";
import { configureErrorReporting, flushErrors, installCrashReporting } from "@kojyai/shared/error-reporting";
import { Supervisor, PROJECTS_DIR, VENVS_DIR } from "./supervisor.js";
import { RunnerLock, describeRunner, type RunnerIdentity } from "./runnerLock.js";
import { FOLDER_KEY, PACKAGE_SITE_RECHECK_KEY, folderId, folderMismatch, type FolderAnnouncement } from "@kojyai/shared/projects";
import type { PackageSiteStatus } from "./pipErrors.js";
import { initSandbox, sandboxReport } from "./sandbox.js";
import { initEgress, egressReport } from "./egress.js";
import { startEgressWatch } from "./egressWatch.js";
import { Agent } from "./agent/agent.js";
import { setUsageSink, syncJobOrders, testLanes } from "./agent/groq.js";
import { explainError } from "./agent/explain.js";
import { Terminals } from "./terminal.js";
import { GitService } from "./git.js";
import { startGitWatch } from "./gitWatch.js";
import { runJobNow, startJobs } from "./jobs.js";
import { AlertWatcher } from "./alerts.js";
import { diskUse, startTidy, type TidyResult } from "./tidy.js";
import { startAccessSweep } from "./openAccess.js";
import { setReportRedHook } from "./agent/checkup.js";
import { resourcesAction } from "./resourcesPanel.js";
import { botProjects as botProjectsTable } from "@kojyai/db/schema";
import { eq as eqOp } from "drizzle-orm";
import { roomAction } from "./roomPanel.js";
import { discordAction } from "./discordPanel.js";
import { Inspector } from "./inspect.js";
import { TestRooms } from "./agent/testRoom.js";
import { RUNNER_REPLY_PREFIX, TERM_IN_PREFIX } from "@kojyai/shared/projects";

const log = createLogger("runner-boot");
// Errors to Sentry when SENTRY_DSN is set (see @kojyai/shared/error-reporting).
if (configureErrorReporting({ service: "kojyai-runner" })) installCrashReporting();
const CONTROL_PREFIX = "project_control:";

/**
 * Is this runner's PROJECTS_DIR the folder the website announced? At boot,
 * with nothing announced yet, the folder gets its id (the API then finds and
 * announces the same one when it shares the folder).
 */
async function checkFolder(redis: Redis, boot: boolean): Promise<{ problem: string | null }> {
  const raw = await redis.get(FOLDER_KEY);
  let api: FolderAnnouncement | null = null;
  try { api = raw ? JSON.parse(raw) as FolderAnnouncement : null; } catch { api = null; }
  const id = folderId(PROJECTS_DIR, boot && !api);
  if (!api && boot) log.warn(`The website hasn't announced its bot folder yet; using ${PROJECTS_DIR}.`);
  return { problem: folderMismatch({ path: PROJECTS_DIR, id }, api) };
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!process.env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY is not set");

  const { db, pool } = await createDb({
    url: process.env.DATABASE_URL,
    max: 4,
    log: { info: (m) => log.info(m), warn: (o, m) => log.warn(o as object, m ?? "") },
  });
  // The API normally applies migrations; doing it here too means the runner
  // can start first without failing on a missing table.
  if (process.env.DB_AUTO_MIGRATE !== "false") await runMigrations(db);
  await watchStoredEmail(() => readAppKey(db, EMAIL_SETTINGS_KEY)); // alerts by email: the key the owner added on the Status page

  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const redisOptions = {
    ...resolveRedisTls(url, (f, m) => log.warn(f, m)).options,
    password: process.env.REDIS_PASSWORD || undefined,
    retryStrategy: (times: number) => Math.min(times * 500, 5000),
  };
  const sub = new Redis(url, redisOptions);
  const redis = new Redis(url, redisOptions); // a subscribed connection can't run commands
  for (const c of [sub, redis]) c.on("error", (e: Error) => log.warn(`Redis error: ${e.message}`));

  // The same bot folder as the website, or nothing would run the right code.
  // Checked first, so a runner pointed at the wrong folder says so at once.
  const ready0 = (c: Redis) => (c.status === "ready" ? Promise.resolve() : new Promise<void>((res) => c.once("ready", () => res())));
  await ready0(redis);
  const early = await checkFolder(redis, true);
  if (early.problem) throw new Error(early.problem);

  // One runner at a time: wait here until no other runner works. Nothing
  // below (bots, Kojy, shells, timers) starts before this runner has the lock.
  const lock = new RunnerLock(redis);
  let closing = false;
  const standby = setInterval(() => void redis.set(`runner:standby:${lock.me.id}`, JSON.stringify(lock.me), "EX", 30).catch(() => undefined), 10_000);
  standby.unref();
  // Stopped while waiting: nothing has started yet, so just leave.
  const leaveWhileWaiting = () => { closing = true; void redis.del(`runner:standby:${lock.me.id}`).finally(() => process.exit(0)); };
  process.once("SIGTERM", leaveWhileWaiting);
  process.once("SIGINT", leaveWhileWaiting);
  const got = await lock.acquire((holder) => log.warn(
    `Another runner is active (${holder ? describeRunner(holder) : "unknown"}). This one (${describeRunner(lock.me)}) waits and takes over if it stops.`,
  ), () => closing);
  clearInterval(standby);
  process.off("SIGTERM", leaveWhileWaiting);
  process.off("SIGINT", leaveWhileWaiting);
  await redis.del(`runner:standby:${lock.me.id}`).catch(() => undefined);
  if (!got) return;
  log.info(`This is the active runner: ${describeRunner(lock.me)}`);
  // Renew the lock from now on, not after start-up: starting the bots can take
  // longer than the lock lasts on a small server, and a lock that expired
  // during start-up looked like "another runner took over" (restart loop).
  // Until shutdown() exists below, losing the lock just exits.
  let onLockLost = (holder: RunnerIdentity | null): void => {
    log.fatal(`Another runner took over (${holder ? describeRunner(holder) : "unknown"}) — stopping this one.`);
    process.exit(1);
  };
  lock.keepAlive((holder) => onLockLost(holder), () => log.warn("The runner lock expired while this runner was busy (no other runner had it) — took it back."));

  // Checked again: the website may have moved while this runner waited.
  const folder = await checkFolder(redis, false);
  if (folder.problem) {
    await lock.release();
    throw new Error(folder.problem);
  }

  const supervisor = new Supervisor(db);
  // V-01: per-project users for Python code; closes the shared folders to other users.
  initSandbox([PROJECTS_DIR, VENVS_DIR]);
  // S0: what bots may reach on the network (needs the sandbox: it tells bots apart by user).
  initEgress(sandboxReport().enabled);

  setUsageSink(redis); // per-model AI usage for the chat's "AI models" circle
  const agent = new Agent(db, supervisor, redis);
  // The owner's shells and the Git panel (both run as the project's sandbox user).
  const terminals = new Terminals(db, supervisor, redis);
  const git = new GitService(db, redis);
  const inspector = new Inspector(db, redis, (uuid, trigger) => agent.startReport(uuid, trigger)); // the website's questions about a bot's code
  const testRooms = new TestRooms(redis, (uuid) => agent.toolContext(uuid)); // the browser's test room
  agent.git = git; // Kojy's git tool
  await agent.resetStates();
  // Subscribe only once both connections are fully ready: a subscribe issued
  // while ioredis is still connecting could leave the runner deaf to start/
  // stop commands (seen once in the all-in-one container). A self-test
  // message proves the subscription works, now and every minute after.
  const ready = (c: Redis) => (c.status === "ready" ? Promise.resolve() : new Promise<void>((res) => c.once("ready", () => res())));
  await Promise.all([ready(sub), ready(redis)]);
  await sub.psubscribe(`${CONTROL_PREFIX}*`, `${TERM_IN_PREFIX}*`);
  const SELFTEST = `${CONTROL_PREFIX}__selftest__`;
  let lastSelftest = 0;
  const checkSubscription = async (): Promise<void> => {
    const sentAt = Date.now();
    await redis.publish(SELFTEST, String(sentAt)).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 3000));
    if (lastSelftest >= sentAt) return;
    log.error("Not receiving control messages from the API — resubscribing");
    sub.disconnect(true); // reconnects, and ioredis resubscribes by itself
  };
  sub.on("pmessage", (_pattern: string, channel: string, raw: string) => {
    if (channel === SELFTEST) { lastSelftest = Number(raw) || Date.now(); return; }
    if (channel.startsWith(TERM_IN_PREFIX)) { terminals.input(channel.slice(TERM_IN_PREFIX.length), raw); return; }
    const uuid = channel.slice(CONTROL_PREFIX.length);
    const verified = verifyBotControlMessage(uuid, raw);
    if (!verified.ok) { log.warn(`Rejected project_control message for ${uuid}: ${verified.reason}`); return; }
    if (verified.action === "purge") terminals.closeProject(uuid);
    const target = verified.action.startsWith("agent") ? agent.handle(uuid, verified.action)
      : verified.action === "terminal_open" ? terminals.open(uuid, verified.payload)
      : verified.action === "git" ? git.handle(uuid, verified.payload)
      : verified.action === "inspect" ? inspector.handle(uuid, verified.payload)
      : verified.action === "testroom" ? testRooms.handle(uuid, verified.payload)
      : verified.action === "explain" ? explainError(String(verified.payload?.text ?? "")).then((r) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify(r)))
      : verified.action === "room" ? roomAction(supervisor, uuid, verified.payload ?? {}).then((r) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify(r)))
      : verified.action === "job_run" ? db.select({ id: botProjectsTable.id }).from(botProjectsTable).where(eqOp(botProjectsTable.uuid, uuid)).limit(1)
        .then(([p]) => (p ? runJobNow(db, supervisor, p.id, Number(verified.payload?.jobId)) : { ok: false, msg: "No such bot." }))
        .then((r) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify(r)))
      : verified.action === "resources" ? Promise.resolve(resourcesAction(supervisor, uuid)).then((r) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify(r)))
      : verified.action === "discord" ? discordAction(db, supervisor, uuid, verified.payload ?? {}).then((r) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify(r)))
      : verified.action === "aitest" ? testLanes().then((results) => redis.publish(`${RUNNER_REPLY_PREFIX}${String(verified.payload?.requestId)}`, JSON.stringify({ results })))
      : supervisor.handle(uuid, verified.action, verified.payload);
    target
      .catch((err) => log.error({ err, uuid, action: verified.action }, "Control action failed"));
  });

  await checkSubscription();
  setInterval(() => void checkSubscription(), 60_000).unref();

  await supervisor.restoreAll();
  // Step 19: the AI page's order of the AIs for each job.
  await syncJobOrders(redis);
  setInterval(() => void syncJobOrders(redis), 30_000).unref();
  startJobs(db, supervisor); // step 34: scheduled jobs
  supervisor.resources.start(); // step 35: memory limits, fair CPU, the resources graph
  const alerts = new AlertWatcher(db); // step 36: alerts that reach the owner
  alerts.start();
  setReportRedHook((projectId, detail) => alerts.raise(projectId, "report_red", detail));
  startGitWatch({ redis, git, check: (uuid, branch, message) => agent.checkPulled(uuid, branch, message) }); // step 27: Watch this branch
  startAccessSweep(db); // what bots made private stays readable for Kojy and the backups
  startEgressWatch(db); // security S0/S4: bots that hit the egress firewall
  log.info("Runner ready");

  // Heartbeat + host stats for the Infrastructure page (the runner sees the
  // bots' volume, so it reports disk space too). Expires if the runner dies.
  const projectsDir = PROJECTS_DIR;
  let tidy: TidyResult | null = null;
  startTidy(db, VENVS_DIR, projectsDir, (r) => { tidy = r; }); // step 37: package folders of deleted bots
  let folderProblem: string | null = null;
  // Step 11: can bots reach the package site (PyPI or PIP_INDEX_URL)? Checked
  // every 10 minutes, or right away when the Status page asks.
  let packageSite: PackageSiteStatus | null = null;
  let checkingSite = false;
  let pythonWarned = false;
  const checkSite = async () => {
    if (checkingSite) return;
    checkingSite = true;
    try {
      packageSite = await supervisor.checkPackageSite();
      if (!packageSite.ok) log.warn(packageSite.problem ?? "Can't reach the package site");
      if (packageSite.pythonProblem && !pythonWarned) { pythonWarned = true; log.warn(packageSite.pythonProblem); }
    } finally { checkingSite = false; }
  };
  void checkSite();
  setInterval(() => void checkSite(), 10 * 60_000).unref();
  const beat = async () => {
    if (await redis.getdel(PACKAGE_SITE_RECHECK_KEY).catch(() => null)) await checkSite();
    // The website may have been moved to another folder since this runner started.
    folderProblem = (await checkFolder(redis, false).catch(() => ({ problem: folderProblem }))).problem;
    if (folderProblem) log.error(folderProblem);
    const disk = await diskUse(projectsDir); // step 37: warn at 80% full
    await redis.set("runner:heartbeat", JSON.stringify({
      ts: Date.now(), bots: supervisor.runningCount(), rssMb: Math.round(process.memoryUsage().rss / 1048576),
      load: os.loadavg().map((n) => +n.toFixed(2)), cpus: os.cpus().length,
      memTotalMb: Math.round(os.totalmem() / 1048576), memFreeMb: Math.round(os.freemem() / 1048576),
      uptimeS: Math.round(process.uptime()), hostUptimeS: Math.round(os.uptime()), disk, sandbox: sandboxReport(), egress: egressReport(),
      runner: lock.me, projectsDir: PROJECTS_DIR, folderProblem, packageSite, checkingPackageSite: checkingSite, tidy,
    }), "EX", 60).catch(() => undefined);
  };
  void beat();
  setInterval(() => void beat(), 15_000).unref();

  const shutdown = async (signal: string, code = 0) => {
    if (closing) return;
    closing = true;
    log.info(`${signal} — stopping bots`);
    terminals.closeAll();
    await testRooms.shutdown().catch(() => undefined);
    await supervisor.shutdown();
    await lock.release();
    await Promise.allSettled([sub.quit(), redis.quit(), pool.end()]);
    process.exit(code);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT",  () => void shutdown("SIGINT"));
  // Another runner has the lock now (this one was frozen or cut off for longer
  // than the lock lasts): stop at once, so two never run the same bots.
  onLockLost = (holder) => {
    log.fatal(`Another runner took over (${holder ? describeRunner(holder) : "unknown"}) — stopping this one.`);
    void shutdown("lost the runner lock", 1);
  };
}

main().catch((err) => {
  log.fatal({ err }, "Runner failed to start");
  void flushErrors(2000).finally(() => process.exit(1));
});
