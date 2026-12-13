/**
 * Asking the runner something and waiting for its answer: a signed control
 * message carrying a requestId; the runner publishes its answer on
 * runner_reply:<requestId>. Used by git and by "inspect" (a bot's commands).
 * OWNERSHIP: apps/api/src/modules/projects
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { signBotControlMessage } from "@kojyai/shared/crypto";
import { RUNNER_REPLY_PREFIX } from "@kojyai/shared/projects";
import { getRedisPublisher, listenChannel } from "../../utils/redis.js";

/** Sends `action` with `payload` (plus a requestId) to the runner and returns its parsed answer. */
export async function askRunner<T>(uuid: string, action: string, payload: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const pub = getRedisPublisher();
  if (!pub) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "The bot runner can't be reached right now (Redis is down)." });
  const requestId = randomUUID();
  let stop: (() => void) | null = null;
  try {
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new TRPCError({ code: "TIMEOUT", message: "The bot runner didn't answer. Is it running?" })), timeoutMs);
      listenChannel(`${RUNNER_REPLY_PREFIX}${requestId}`, (raw) => {
        clearTimeout(timer);
        try { resolve(JSON.parse(raw) as T); } catch { reject(new Error("Bad reply from the runner")); }
      }).then((s) => {
        stop = s;
        return pub.publish(`project_control:${uuid}`, signBotControlMessage(uuid, action, { ...payload, requestId }));
      }).catch((err: unknown) => { clearTimeout(timer); reject(err instanceof Error ? err : new Error(String(err))); });
    });
  } finally {
    (stop as (() => void) | null)?.();
  }
}

type InspectReply<T> = { ok: true; data: T } | { ok: false; message: string };

/** A read-only question about a bot's code (see apps/runner/src/inspect.ts). */
export async function inspectBot<T>(uuid: string, op: "commands" | "report", timeoutMs = 30_000, extra: Record<string, unknown> = {}): Promise<T> {
  const reply = await askRunner<InspectReply<T>>(uuid, "inspect", { ...extra, op }, timeoutMs);
  if (!reply.ok) throw new TRPCError({ code: "BAD_REQUEST", message: reply.message });
  return reply.data;
}

/** After new code (an upload, a GitHub pull or import): the runner checks it and puts the report card in the chat. Never fails the caller. */
export function reportAfterUpload(uuid: string): void {
  void inspectBot(uuid, "report", 15_000, { trigger: "upload" }).catch(() => undefined);
}

/** The browser's test room (apps/runner/src/agent/testRoom.ts): start, send, stop, replay, save. */
export async function testRoom<T>(uuid: string, op: "start" | "send" | "stop" | "replay" | "save", extra: Record<string, unknown> = {}): Promise<T> {
  // Starting can install the bot's packages first.
  const reply = await askRunner<InspectReply<T>>(uuid, "testroom", { ...extra, op }, op === "start" || op === "replay" ? 180_000 : 15_000);
  if (!reply.ok) throw new TRPCError({ code: "BAD_REQUEST", message: reply.message });
  return reply.data;
}
