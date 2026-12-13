/**
 * Step 35: the bot page's resources card: memory and CPU over the last 10
 * minutes, the memory limit, and how big the bot's folder is.
 * OWNERSHIP: apps/runner
 */
import path from "node:path";
import { PROJECTS_DIR } from "@kojyai/shared/projects";
import { DISK_WARN_MB, folderMb, type Sample } from "./limits.js";
import type { Supervisor } from "./supervisor.js";

const disk = new Map<string, { at: number; mb: number }>();

export function resourcesAction(supervisor: Pick<Supervisor, "resources" | "isRunning">, uuid: string): { running: boolean; samples: Sample[]; diskMb: number; diskWarnMb: number } {
  const cached = disk.get(uuid);
  let diskMb = cached?.mb ?? 0;
  if (!cached || Date.now() - cached.at > 60_000) {
    diskMb = folderMb(path.join(PROJECTS_DIR, uuid));
    disk.set(uuid, { at: Date.now(), mb: diskMb });
  }
  return { running: supervisor.isRunning(uuid), samples: supervisor.resources.history(uuid), diskMb, diskWarnMb: DISK_WARN_MB };
}
