/**
 * Step 32: the website's Discord panel for a Discord bot — the invite link
 * with exactly the permissions its code uses, the special settings to turn on
 * in the Developer Portal, where its commands are synced, its servers and
 * members, and "Update on my test server now".
 * OWNERSHIP: apps/runner
 */
import type { Database } from "@kojyai/db";
import { botProjects } from "@kojyai/db/schema";
import { eq } from "drizzle-orm";
import { appIdFromToken, INTENT_LABEL, inviteUrl, neededPermissions, permissionNames, requestedIntents } from "./agent/discord.js";
import { discordSecrets, loadSecrets, projectCodeFiles } from "./agent/tools.js";
import type { DiscordLive, Supervisor } from "./supervisor.js";

export interface DiscordPanel {
  ok: boolean; msg?: string; running: boolean;
  /** Set once DISCORD_TOKEN is saved. */
  invite: { url: string; permissions: string[] } | null;
  /** The special (privileged) settings the code asks for, in the portal's words. */
  portal: string[];
  testServer: string | null;
  live: DiscordLive | null;
}

export async function discordAction(db: Database, supervisor: Pick<Supervisor, "roomCommand" | "discordState" | "isRunning">, uuid: string, payload: Record<string, unknown>): Promise<DiscordPanel> {
  const [project] = await db.select({ id: botProjects.id }).from(botProjects).where(eq(botProjects.uuid, uuid)).limit(1);
  const running = supervisor.isRunning(uuid);
  if (!project) return { ok: false, msg: "No such bot.", running, invite: null, portal: [], testServer: null, live: null };
  const { token, guildId } = discordSecrets(await loadSecrets(db, project.id));
  const files = projectCodeFiles(uuid);
  const appId = token ? appIdFromToken(token) : null;
  const permissions = neededPermissions(files);
  const base = {
    running,
    invite: appId ? { url: inviteUrl(appId, permissions, guildId), permissions: permissionNames(permissions) } : null,
    portal: [...requestedIntents(files).keys()].map((i) => INTENT_LABEL[i]),
    testServer: guildId ?? null,
  };
  if (payload.op === "sync") {
    if (!guildId) return { ...base, ok: false, msg: "Save your test server's id as DISCORD_GUILD_ID in Secrets first.", live: supervisor.discordState(uuid) };
    const r = await supervisor.roomCommand(uuid, { op: "sync", guild: guildId }, 15_000);
    return { ...base, ok: r.ok, ...(r.msg ? { msg: r.msg } : {}), live: supervisor.discordState(uuid) };
  }
  return { ...base, ok: true, live: supervisor.discordState(uuid) };
}
