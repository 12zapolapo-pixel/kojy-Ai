/**
 * Keeps a bot's files readable for KojyAI. A bot runs as its own Linux user;
 * its folder's ACL lets the runner and the website in. But code that makes a
 * folder or file private (mkdir 0700, a temp file saved as 0600) shuts that
 * entry for everyone else: Kojy couldn't copy the bot to test it (and undid
 * its own fixes, 2026-12-19), and the nightly backup missed the bot. So the
 * bot's user opens its own files again: before Kojy works on them, and every
 * hour for the backups.
 *
 * Folders whose name starts with a dot stay as they are: caches and settings
 * of programs, and some programs insist on them being private (.ssh, .gnupg).
 * OWNERSHIP: apps/runner
 */
import { existsSync } from "node:fs";
import type { Database } from "@kojyai/db";
import { botProjects } from "@kojyai/db/schema";
import { projectDir } from "@kojyai/shared/projects";
import { createLogger } from "./logger.js";
import { sandboxStatus, sandboxUid, spawnAs } from "./sandbox.js";

const log = createLogger("access");
const SWEEP_MS = 3600_000;
const LIMIT_MS = 30_000;

/** The find command, run as the bot's user: its own private folders and files get the runner's access back. */
export function openArgs(dir: string, uid: number, me: number): string[] {
  const own = ["-user", String(uid)];
  const give = (spec: string) => ["-exec", "setfacl", "-m", spec, "{}", "+"];
  return [
    dir, "-xdev", "-mindepth", "1",
    "(", "-type", "d", "(", "-name", ".*", "-o", "-name", "node_modules", "-o", "-name", "venv", ")", "-prune", ")",
    "-o", "(", "-type", "d", ...own, "!", "-perm", "-070", ...give(`u:${me}:rwx,m::rwx,d:u:${me}:rwX,d:u:${uid}:rwX,d:m::rwX,d:o::-`), ")",
    "-o", "(", "-type", "f", ...own, "!", "-perm", "-060", ...give(`u:${me}:rwX,m::rwX`), ")",
  ];
}

/** Opens what the bot made private in its folder. Never throws: whatever stays closed is skipped by those who read it. */
export async function openToKojy(dir: string, uid: number): Promise<void> {
  if (!sandboxStatus().enabled || !existsSync(dir)) return;
  await new Promise<void>((resolve) => {
    try {
      const { child, kill } = spawnAs(uid, "find", openArgs(dir, uid, process.getuid?.() ?? 1000), {
        stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
      });
      let err = "";
      child.stderr?.on("data", (d: Buffer) => { if (err.length < 500) err += d.toString("utf8"); });
      const timer = setTimeout(() => kill("SIGKILL"), LIMIT_MS);
      const done = (): void => { clearTimeout(timer); if (err.trim()) log.debug({ dir, err: err.slice(0, 300) }, "Some of a bot's files stay private"); resolve(); };
      child.once("exit", done);
      child.once("error", done);
    } catch { resolve(); }
  });
}

/** Every bot's folder, one after another: a few minutes after the start, then hourly (the nightly backup reads them all). */
export function startAccessSweep(db: Database): void {
  let running = false;
  const sweep = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (const p of await db.select({ id: botProjects.id, uuid: botProjects.uuid }).from(botProjects)) await openToKojy(projectDir(p.uuid), sandboxUid(p.id));
    } catch (err) {
      log.warn({ err }, "Couldn't go through the bots' folders");
    } finally { running = false; }
  };
  setTimeout(() => void sweep(), 2 * 60_000).unref();
  setInterval(() => void sweep(), SWEEP_MS).unref();
}
