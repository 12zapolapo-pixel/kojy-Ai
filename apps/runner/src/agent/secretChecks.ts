/**
 * Checks that a secret really works (a Highrise token and room, AI keys,
 * Discord and Telegram tokens), for Kojy's check_secrets tool.
 * Step 42: kept apart from tools.ts.
 * OWNERSHIP: apps/runner/src/agent
 */
import WebSocket from "ws";

export function checkHighrise(token: string, roomId: string): Promise<string> {
  if (process.env.HIGHRISE_VALIDATION_MODE === "relaxed") return Promise.resolve("not checked (validation is relaxed on this server)");
  const url = process.env.HR_BOTAPI_URL ?? "wss://highrise.game/web/botapi";
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: { "room-id": roomId, "api-token": token, "user-agent": "kojyai-secret-check" } });
    const done = (msg: string) => { clearTimeout(timer); ws.removeAllListeners(); ws.terminate(); resolve(msg); };
    const timer = setTimeout(() => done("no answer from Highrise within 15s (check the room ID)"), 15_000);
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(String(raw)) as { _type?: string; message?: string };
        done(m._type === "SessionMetadata" ? "OK — Highrise accepted the token and room" : `rejected by Highrise: ${m.message ?? m._type}`);
      } catch { done("unexpected answer from Highrise"); }
    });
    ws.on("unexpected-response", (_req, res) => done(`rejected by Highrise (HTTP ${res.statusCode}) — the token or room ID is wrong`));
    ws.on("error", (e) => done(`couldn't connect to Highrise: ${e.message}`));
  });
}

export async function checkBearer(url: string, key: string): Promise<string> {
  try {
    const res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    return res.ok ? "OK — key accepted" : res.status === 401 || res.status === 403 ? "rejected — the key is wrong or revoked" : `unexpected answer (HTTP ${res.status})`;
  } catch (e) { return `couldn't check: ${(e as Error).message}`; }
}

/** A Discord bot token: asks Discord who the bot is. */
export async function checkDiscordToken(token: string): Promise<string> {
  try {
    const res = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bot ${token.replace(/^Bot\s+/i, "")}` }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const me = await res.json() as { username?: string; bot?: boolean };
      return me.bot === false ? "rejected — that's a user account token, not a bot token (use the token from the Developer Portal → Bot)" : `OK — Discord accepted it (bot "${me.username ?? "?"}")`;
    }
    return res.status === 401 ? "rejected — Discord says the token is wrong or was reset (Developer Portal → Bot → Reset Token, then save the new one)"
      : `unexpected answer from Discord (HTTP ${res.status})`;
  } catch (e) { return `couldn't check: ${(e as Error).message}`; }
}

/** A Discord server id: the right shape, and (with a working token) whether the bot is in that server. */
export async function checkDiscordGuild(id: string, token: string | undefined): Promise<string> {
  if (!/^\d{17,20}$/.test(id.trim())) return "rejected — a server ID is a 17–20 digit number (Discord: Developer Mode on, right-click the server → Copy Server ID)";
  if (!token) return "looks like a server ID (can't check membership without DISCORD_TOKEN)";
  try {
    const res = await fetch(`https://discord.com/api/v10/guilds/${id.trim()}`, { headers: { authorization: `Bot ${token.replace(/^Bot\s+/i, "")}` }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) { const g = await res.json() as { name?: string }; return `OK — the bot is in the server "${g.name ?? "?"}"`; }
    return res.status === 403 || res.status === 404 ? "rejected — the bot isn't in that server yet (invite it with the install link) or the ID is wrong"
      : res.status === 401 ? "couldn't check: DISCORD_TOKEN is rejected" : `unexpected answer from Discord (HTTP ${res.status})`;
  } catch (e) { return `couldn't check: ${(e as Error).message}`; }
}

/** A Telegram bot token (from @BotFather). */
export async function checkTelegramToken(token: string): Promise<string> {
  if (!/^\d+:[\w-]{30,}$/.test(token)) return "rejected — a Telegram bot token looks like 123456789:ABC… (from @BotFather)";
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) { const b = await res.json() as { result?: { username?: string } }; return `OK — Telegram accepted it (@${b.result?.username ?? "?"})`; }
    return res.status === 401 || res.status === 404 ? "rejected — Telegram says the token is wrong or revoked" : `unexpected answer from Telegram (HTTP ${res.status})`;
  } catch (e) { return `couldn't check: ${(e as Error).message}`; }
}
