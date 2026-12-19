/**
 * Sandbox — runs each project's Python code as its own Linux user.
 * OWNERSHIP: apps/runner
 *
 * SECURITY FIX (V-01): bots, `pip install` (whose setup.py runs arbitrary
 * code), check_code and test_in_room used to run as the runner's own user.
 * Same user means a bot could read /proc/<runner>/environ (ENCRYPTION_KEY,
 * DATABASE_URL, every API key in .env) and every other project's code and
 * SQLite data on the shared volume.
 *
 * Now each project gets uid/gid = RUNNER_SANDBOX_UID_BASE + project id:
 *  - Processes start through HELPER, a copy of util-linux `setpriv` that only
 *    the runner's group may execute and that carries just CAP_SETUID and
 *    CAP_SETGID (set in the Dockerfile). Bot users aren't in that group, so
 *    they can't use it to switch back or into another project.
 *  - A different uid can't read the runner's /proc/<pid>/environ.
 *  - Folders: PROJECTS_DIR and VENVS_DIR roots are traverse-only for others
 *    (0711) and every child is closed to others. Each project's own folder and
 *    venv get POSIX ACL entries for that project's user, plus default entries
 *    so files either side creates stay readable/writable by both.
 *  - Signals: a different uid can't be signalled by the runner, so stop/kill
 *    also goes through HELPER (as the bot's own user).
 *
 * RUNNER_SANDBOX=auto (default) uses it when the self-test passes and logs a
 * loud warning otherwise; =on refuses to run Python code without it; =off
 * turns it off. Network rules per bot: egress.ts. Process, file and CPU
 * priority caps: limitArgs() below.
 */

import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger } from "./logger.js";

const log = createLogger("sandbox");

const MODE = (process.env.RUNNER_SANDBOX ?? "auto").toLowerCase();
const HELPER = process.env.RUNNER_SANDBOX_HELPER ?? "/usr/local/libexec/kojy-setpriv";
const UID_BASE = Number(process.env.RUNNER_SANDBOX_UID_BASE ?? 20000);
const KILL_PY = "import os,sys; os.kill(int(sys.argv[1]), int(sys.argv[2]))";
const PYTHON_BIN = process.env.PYTHON_BIN ?? "python3";

let state: { enabled: boolean; reason: string } | null = null;

export class SandboxUnavailableError extends Error {}

/** The lowest uid a bot runs as. */
export function sandboxUidBase(): number {
  return UID_BASE;
}

/** The Linux user a project's code runs as. */
export function sandboxUid(projectId: number): number {
  if (!Number.isInteger(projectId) || projectId <= 0) throw new Error(`Bad project id ${projectId}`);
  return UID_BASE + projectId;
}

function helperArgs(uid: number): string[] {
  return [`--reuid=${uid}`, `--regid=${uid}`, "--clear-groups", "--no-new-privs", "--inh-caps=-all", "--"];
}

/**
 * Security plan S0: caps on every sandboxed process, so one bot can't starve
 * the server. Processes and threads (RLIMIT_NPROC counts per user, and each
 * bot is its own user, so this is per bot), open files, the size of any one
 * file, no core dumps, and a lower CPU priority than the runner and the API.
 * Memory is watched by the supervisor (each bot's own limit, step 35).
 */
export const BOT_LIMITS = {
  procs: Number(process.env.RUNNER_BOT_MAX_PROCS ?? 256),
  files: Number(process.env.RUNNER_BOT_MAX_FILES ?? 4096),
  fileMb: Number(process.env.RUNNER_BOT_MAX_FILE_MB ?? 1024),
  nice: Number(process.env.RUNNER_BOT_NICE ?? 10),
};

export function limitArgs(): string[] {
  const { procs, files, fileMb, nice } = BOT_LIMITS;
  return [
    "prlimit", `--nproc=${procs}`, `--nofile=${files}`, `--fsize=${fileMb * 1024 * 1024}`, "--core=0", "--",
    "nice", "-n", String(nice),
  ];
}

function acl(args: string[]): void {
  const r = spawnSync("setfacl", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`setfacl ${args.join(" ")} failed: ${(r.stderr || "").trim()}`);
}

/**
 * Checks once whether sandboxing works here: the helper can switch users and
 * the volume supports ACLs. Also closes the shared roots to other users.
 */
export function initSandbox(roots: string[]): { enabled: boolean; reason: string } {
  if (state) return state;
  if (MODE === "off") {
    state = { enabled: false, reason: "RUNNER_SANDBOX=off" };
  } else {
    try {
      if (!existsSync(HELPER)) throw new Error(`helper ${HELPER} not found`);
      const probe = spawnSync(HELPER, [...helperArgs(UID_BASE), "id", "-u"], { encoding: "utf8" });
      if (probe.status !== 0 || probe.stdout.trim() !== String(UID_BASE)) {
        throw new Error(`helper can't switch users (${(probe.stderr || probe.error?.message || "").trim() || `exit ${probe.status}`})`);
      }
      for (const root of roots) {
        mkdirSync(root, { recursive: true });
        // Others may pass through to their own folder, but not list or read.
        chmodSync(root, 0o711);
        // New folders the API/runner create here start closed to others.
        acl(["-m", "d:o::-", root]);
        for (const name of readdirSync(root)) {
          const p = path.join(root, name);
          try { acl(["-m", "o::-", p]); } catch (err) { log.warn({ err, path: p }, "Could not close a folder to other users"); }
        }
      }
      // ACLs must really work on this volume (some network disks don't have them).
      const t = mkdtempSync(path.join(roots[0] ?? tmpdir(), ".acl-probe-"));
      try { acl(["-m", `u:${UID_BASE}:rwx`, t]); } finally { rmSync(t, { recursive: true, force: true }); }
      state = { enabled: true, reason: `each project runs as uid ${UID_BASE}+id` };
    } catch (err) {
      state = { enabled: false, reason: (err as Error).message };
    }
  }
  if (state.enabled) log.info({ reason: state.reason }, "Bot sandbox is on");
  else if (MODE === "on") log.error({ reason: state.reason }, "RUNNER_SANDBOX=on but the sandbox can't work — Python code will NOT be run");
  else log.warn({ reason: state.reason }, "⚠ Bot sandbox is OFF — bots run as the runner's own user and can read its secrets and other projects' files. See docs/SECURITY_RUNNER.md.");
  return state;
}

function sandboxState(): { enabled: boolean; reason: string } {
  return state ?? { enabled: false, reason: "not initialised" };
}

/** Whether project code really runs as its own user (the self-test passed). */
export function sandboxStatus(): { enabled: boolean; reason: string } {
  return { ...sandboxState() };
}

/**
 * Whether arbitrary commands (the Shell, Kojy's run_command and run_python)
 * may run. With the sandbox they run as the bot's own user. Without it they
 * would run as the runner's user, which can read the server's secrets, so
 * they're refused unless the owner turned the sandbox off on purpose
 * (RUNNER_SANDBOX=off; RUNNER_TERMINAL_UNSANDBOXED=true is still honoured).
 */
export function unsandboxedCommandsAllowed(): { ok: boolean; reason: string } {
  const s = sandboxState();
  if (s.enabled) return { ok: true, reason: s.reason };
  if (MODE === "off") return { ok: true, reason: "RUNNER_SANDBOX=off (the owner turned the sandbox off)" };
  if (process.env.RUNNER_TERMINAL_UNSANDBOXED === "true") return { ok: true, reason: "RUNNER_TERMINAL_UNSANDBOXED=true" };
  return { ok: false, reason: `the bot sandbox isn't working on this server (${s.reason})` };
}

/** For the Status page: whether the sandbox is on, how it was set, and why it's off. */
export function sandboxReport(): { enabled: boolean; mode: string; reason: string; commandsAllowed: boolean } {
  return { ...sandboxState(), mode: MODE, commandsAllowed: unsandboxedCommandsAllowed().ok };
}

/**
 * Gives `uid` read/write on `dir` (recursively) and makes new files there
 * readable/writable by both the project user and the runner/API user.
 */
export function grantDir(dir: string, uid: number): void {
  if (!sandboxState().enabled) return;
  const me = process.getuid?.() ?? 1000;
  const fileSpec = [`u:${uid}:rwX`, "m::rwX", "o::-"].join(",");
  const dirSpec = [fileSpec, `d:u:${uid}:rwX`, `d:u:${me}:rwX`, "d:m::rwX", "d:o::-"].join(",");
  // Only entries the runner owns: files the bot made already carry the
  // inherited ACL (and only their owner may change it). Never follows or
  // touches symlinks, so a link a bot plants can't redirect a grant onto
  // another project's folder.
  for (const [type, spec] of [["d", dirSpec], ["f", fileSpec]] as const) {
    const r = spawnSync("find", [dir, "-type", type, "-uid", String(me), "-exec", "setfacl", "-m", spec, "{}", "+"], { encoding: "utf8" });
    if (r.error) throw r.error;
    if (r.status !== 0 && !onlyUnreadableBotFolders(r.stderr || "")) throw new Error(`Could not grant ${dir} to uid ${uid}: ${(r.stderr || "").trim().slice(0, 300)}`);
  }
}

/**
 * find's complaints are all about folders it may not open: ones the bot made
 * private (a browser's cache, ~/.config). Those are the bot's own, so they
 * need no grant, and nothing in them is the runner's.
 */
export function onlyUnreadableBotFolders(stderr: string): boolean {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /^find: .+: Permission denied$/.test(l));
}

/** Like grantDir, but the (large) recursive pass only runs once per folder and uid. */
export function grantDirOnce(dir: string, uid: number): void {
  if (!sandboxState().enabled) return;
  const marker = path.join(dir, ".kojy-sandbox-uid");
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === String(uid)) return;
  grantDir(dir, uid);
  writeFileSync(marker, String(uid));
}

export interface Sandboxed {
  child: ChildProcess;
  /** Signal the process (works across users). */
  kill: (signal?: NodeJS.Signals) => void;
}

/**
 * Spawns `cmd` as the project's user when the sandbox is on. With
 * RUNNER_SANDBOX=on and no working sandbox, throws instead of running.
 */
export function spawnAs(uid: number, cmd: string, args: string[], opts: SpawnOptions): Sandboxed {
  const { enabled, reason } = sandboxState();
  if (!enabled && MODE === "on") throw new SandboxUnavailableError(`The bot sandbox isn't working (${reason}); Python code won't run.`);
  const child = enabled ? spawn(HELPER, [...helperArgs(uid), ...limitArgs(), cmd, ...args], opts) : spawn(cmd, args, opts);
  const kill = (signal: NodeJS.Signals = "SIGTERM") => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    if (!enabled) { child.kill(signal); return; }
    const num = signalNumber(signal);
    const k = spawn(HELPER, [...helperArgs(uid), PYTHON_BIN, "-c", KILL_PY, String(child.pid), String(num)], { stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
    k.once("error", (err) => log.warn({ err, pid: child.pid }, "Could not signal a sandboxed process"));
  };
  child.once("error", () => undefined);
  return { child, kill };
}

/** Runs `cmd` as the project's user and collects its output (stdout and stderr, up to 20,000 characters); killed after `timeoutMs`. */
export function captureAs(uid: number, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let started: Sandboxed;
    try { started = spawnAs(uid, cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { resolve({ code: -1, out: (e as Error).message }); return; }
    const { child, kill } = started;
    let out = "";
    const add = (d: Buffer) => { if (out.length < 20_000) out += d.toString("utf8"); };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const timer = setTimeout(() => kill("SIGKILL"), timeoutMs);
    child.once("error", (e) => { clearTimeout(timer); resolve({ code: -1, out: e.message }); });
    child.once("exit", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

function signalNumber(signal: NodeJS.Signals): number {
  const map: Partial<Record<NodeJS.Signals, number>> = { SIGTERM: 15, SIGKILL: 9, SIGINT: 2, SIGHUP: 1 };
  return map[signal] ?? 15;
}

/** For tests: forget the cached self-test result. */
export function _resetSandboxForTests(): void {
  state = null;
}
