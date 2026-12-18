/**
 * Step 34: a bot's web address. /b/<uuid>/… (or /b/<custom name>/…) is forwarded to the port the bot
 * listens on (PORT), when its owner turned the address on; with a password
 * set, the browser asks for it first. Plain HTTP only (no WebSockets).
 *
 * Security plan S3: a bot's pages are the bot owner's code, served from the
 * website's own address. Every answer carries `Content-Security-Policy:
 * sandbox`, so the browser gives it an opaque origin: its scripts can't read
 * the website's storage (the sign-in token), its cookies, or windows of the
 * website they open. Rate-limited per visitor and per bot, with a body cap,
 * and errors never show addresses, ports or the bot's output.
 * OWNERSHIP: apps/api
 */
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { botWebPort, checkWebPassword, WEB_NAME_RE } from "@kojyai/shared/projects";
import { checkRateLimit } from "@kojyai/security";
import { db, schema } from "../../db/client.js";
import { getRedis } from "../../utils/redis.js";
import { resolveClientIp } from "../../utils/clientIp.js";
import { BOT_PAGE_CORS, BOT_PAGE_CSP, botPreflight, scopeCookie } from "./webSafety.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Not passed either way: they describe one hop, not the request. */
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authorization", "te", "trailer", "host", "content-length", "content-encoding"]);

/** The API's own body limit (boot.ts) is 2 MB, so this is the real cap for webhooks and forms. */
const MAX_BODY = 2 * 1024 * 1024;
const PER_VISITOR = Number(process.env.BOT_WEB_PER_IP_PER_MIN ?? 600);
const PER_BOT = Number(process.env.BOT_WEB_PER_BOT_PER_MIN ?? 3000);
/** How long the bot has to start answering. */
const ANSWER_MS = 30_000;
/** How long a whole answer may take to pass through: big files (a 3D world's data) on a slow phone take minutes. */
const TRANSFER_MS = Number(process.env.BOT_WEB_TRANSFER_SECONDS ?? 600) * 1000;

const SAFE: Record<string, string> = {
  "content-security-policy": BOT_PAGE_CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
};
/** Headers the bot may not send: they'd loosen what SAFE sets. Cookies are rewritten (scopeCookie). */
const DROP_FROM_BOT = new Set(["set-cookie", "set-cookie2", "content-security-policy", "content-security-policy-report-only", "x-frame-options", "access-control-allow-origin", "access-control-allow-credentials", "strict-transport-security", "clear-site-data", "service-worker-allowed"]);

const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...SAFE, ...headers } });

export const botWebRoutes = new Hono();

botWebRoutes.all("/:key/*", async (c) => {
  // The bot's id, or the custom name its owner gave the address.
  const key = c.req.param("key");
  const byId = UUID.test(key);
  if (!byId && !WEB_NAME_RE.test(key)) return text(404, "Not found.");
  // "/b/<key>" without the last slash: the page's relative links (data/…) need it.
  // 302: a custom name can be changed or given to another bot later, so browsers shouldn't remember this for good.
  const visited = new URL(c.req.url);
  if (visited.pathname.endsWith(`/b/${key}`)) return c.redirect(`/b/${key}/${visited.search}`, 302);
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const ip = resolveClientIp(env?.incoming?.socket?.remoteAddress, c.req.header("x-forwarded-for"));
  const limit = await checkRateLimit(getRedis(), `${key}:${ip}`, { windowMs: 60_000, maxHits: PER_VISITOR, keyPrefix: "rl:botweb" });
  if (!limit.allowed) return text(429, "Too many requests: slow down.", { "retry-after": "60" });

  const [p] = await db.select({ id: schema.botProjects.id, uuid: schema.botProjects.uuid, on: schema.botProjects.webEnabled, password: schema.botProjects.webPassword })
    .from(schema.botProjects).where(byId ? eq(schema.botProjects.uuid, key) : eq(schema.botProjects.webName, key)).limit(1);
  if (!p || !p.on) return text(404, "This bot has no web address.");
  // Counted per bot, whichever of its addresses (id or name) was used.
  const all = await checkRateLimit(getRedis(), p.uuid, { windowMs: 60_000, maxHits: PER_BOT, keyPrefix: "rl:botweb:all" });
  if (!all.allowed) return text(429, "This bot's page is very busy right now. Try again in a minute.", { "retry-after": "60" });
  const preflight = botPreflight(c.req.method, c.req.header("access-control-request-method"), c.req.header("access-control-request-headers"));
  if (preflight) return new Response(null, { status: 204, headers: { ...SAFE, ...preflight } });

  const headers = new Headers();
  c.req.raw.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase())) headers.set(k, v); });
  if (p.password) {
    const auth = c.req.header("authorization") ?? "";
    const given = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString("utf8").split(":").slice(1).join(":") : "";
    if (!given || !checkWebPassword(given, p.password)) return text(401, "This bot's page needs its password.", { "www-authenticate": 'Basic realm="KojyAI bot", charset="UTF-8"' });
    headers.delete("authorization");
  }

  // The address the visitor used: links, redirects and cookies stay under it.
  const prefix = `/b/${key}`;
  const url = new URL(c.req.url);
  const rest = url.pathname.slice(url.pathname.indexOf(prefix) + prefix.length) || "/";
  headers.set("x-forwarded-prefix", prefix);
  headers.set("x-forwarded-host", url.host);
  const target = `http://${process.env.RUNNER_BOT_HOST ?? "127.0.0.1"}:${botWebPort(p.id)}${rest}${url.search}`;
  try {
    const method = c.req.method;
    // A body is read whole (webhooks are small): simple servers need its length, not chunks.
    let body: ArrayBuffer | undefined;
    if (method !== "GET" && method !== "HEAD") {
      if (Number(c.req.header("content-length") ?? 0) > MAX_BODY) return text(413, "That's too big for a bot's web address (2 MB at most).");
      body = await c.req.arrayBuffer();
      if (body.byteLength > MAX_BODY) return text(413, "That's too big for a bot's web address (2 MB at most).");
    }
    // The bot gets ANSWER_MS to start answering; the answer itself may then stream for up to TRANSFER_MS.
    const stop = new AbortController();
    const answerTimer = setTimeout(() => stop.abort(), ANSWER_MS);
    let res: Response;
    try {
      res = await fetch(target, { method, headers, redirect: "manual", signal: stop.signal, ...(body ? { body } : {}) });
    } finally {
      clearTimeout(answerTimer);
    }
    setTimeout(() => stop.abort(), TRANSFER_MS).unref();
    const out = new Headers();
    res.headers.forEach((v, k) => { const key = k.toLowerCase(); if (!HOP.has(key) && !DROP_FROM_BOT.has(key)) out.set(k, v); });
    for (const cookie of res.headers.getSetCookie()) out.append("set-cookie", scopeCookie(cookie, prefix));
    for (const [k, v] of Object.entries(SAFE)) out.set(k, v);
    // Password-protected pages stay private: other sites (and the page's own sandboxed reads) can't read them.
    if (!p.password) for (const [k, v] of Object.entries(BOT_PAGE_CORS)) out.set(k, v);
    // A redirect to "/x" stays under the bot's address.
    const loc = out.get("location");
    if (loc?.startsWith("/") && !loc.startsWith("//")) out.set("location", `${prefix}${loc}`);
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return text(502, "The bot isn't answering on its web port. Is it running, and listening on 0.0.0.0 at the port in the PORT variable?");
  }
});

botWebRoutes.all("/:key", (c) => {
  const key = c.req.param("key");
  if (!UUID.test(key) && !WEB_NAME_RE.test(key)) return text(404, "Not found.");
  return c.redirect(`/b/${key}/`, 302);
});
