/**
 * Questions the website asks the runner about a bot's code ("inspect"
 * control messages): answered on runner_reply:<requestId>. Read-only: the
 * bot's code is read, never run.
 *
 *   commands: every command the bot answers (BotCommands)
 * OWNERSHIP: apps/runner/src
 */

import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Database } from "@kojyai/db";
import { botProjects } from "@kojyai/db/schema";
import { RUNNER_REPLY_PREFIX } from "@kojyai/shared/projects";
import { createLogger } from "./logger.js";
import { CommandListError, listCommands } from "./agent/commands.js";

const log = createLogger("inspect");

export type InspectReply = { ok: true; data: unknown } | { ok: false; message: string };

export class Inspector {
  constructor(private db: Database, private redis: Redis) {}

  async handle(uuid: string, payload: Record<string, unknown> | undefined): Promise<void> {
    const requestId = typeof payload?.requestId === "string" && /^[0-9a-f-]{36}$/.test(payload.requestId) ? payload.requestId : null;
    if (!requestId) return;
    const reply = await this.answer(uuid, String(payload?.op ?? ""));
    await this.redis.publish(`${RUNNER_REPLY_PREFIX}${requestId}`, JSON.stringify(reply))
      .catch((err: unknown) => log.warn({ err }, "Could not send an inspect reply"));
  }

  async answer(uuid: string, op: string): Promise<InspectReply> {
    const [project] = await this.db.select({ id: botProjects.id, uuid: botProjects.uuid }).from(botProjects).where(eq(botProjects.uuid, uuid)).limit(1);
    if (!project) return { ok: false, message: "Project not found" };
    try {
      if (op === "commands") return { ok: true, data: await listCommands(project) };
      return { ok: false, message: `Unknown question: ${op}` };
    } catch (err) {
      if (err instanceof CommandListError) return { ok: false, message: err.message };
      log.error({ err, uuid, op }, "Inspect failed");
      return { ok: false, message: "The runner couldn't read the bot's code." };
    }
  }
}
