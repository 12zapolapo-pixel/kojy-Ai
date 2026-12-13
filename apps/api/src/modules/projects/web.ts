/**
 * Step 34: a bot's web address. /b/<uuid>/… is forwarded to the port the bot
 * listens on (PORT), when its owner turned the address on; with a password
 * set, the browser asks for it first. Plain HTTP only (no WebSockets).
 * OWNERSHIP: apps/api
 */
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { botWebPort, checkWebPassword } from "@kojyai/shared/projects";
import { checkRateLimit } from "@kojyai/security";
import { db, schema } from "../../db/client.js";
import { getRedis } from "../../utils/redis.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Not passed either way: they describe one hop, not the request. */
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authorization", "te", "trailer", "host", "content-length", "content-encoding"]);

const MAX_BODY = 10 * 1024 * 1024;

const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

export const botWebRoutes = new Hono();

botWebRoutes.all("/:uuid/*", async (c) => {
  const uuid = c.req.param("uuid");
  if (!UUID.test(uuid)) return text(404, "Not found.");
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "?";
  const limit = await checkRateLimit(getRedis(), `${uuid}:${ip}`, { windowMs: 60_000, maxHits: 600, keyPrefix: "rl:botweb" });
  if (!limit.allowed) return text(429, "Too many requests: slow down.");

  const [p] = await db.select({ id: schema.botProjects.id, on: schema.botProjects.webEnabled, password: schema.botProjects.webPassword })
    .from(schema.botProjects).where(eq(schema.botProjects.uuid, uuid)).limit(1);
  if (!p || !p.on) return text(404, "This bot has no web address.");

  const headers = new Headers();
  c.req.raw.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase())) headers.set(k, v); });
  if (p.password) {
    const auth = c.req.header("authorization") ?? "";
    const given = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString("utf8").split(":").slice(1).join(":") : "";
    if (!given || !checkWebPassword(given, p.password)) return text(401, "This bot's page needs its password.", { "www-authenticate": 'Basic realm="KojyAI bot", charset="UTF-8"' });
    headers.delete("authorization");
  }

  const prefix = `/b/${uuid}`;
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
      if (Number(c.req.header("content-length") ?? 0) > MAX_BODY) return text(413, "That's too big for a bot's web address (10 MB at most).");
      body = await c.req.arrayBuffer();
      if (body.byteLength > MAX_BODY) return text(413, "That's too big for a bot's web address (10 MB at most).");
    }
    const res = await fetch(target, { method, headers, redirect: "manual", signal: AbortSignal.timeout(30_000), ...(body ? { body } : {}) });
    const out = new Headers();
    res.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase())) out.set(k, v); });
    // A redirect to "/x" stays under the bot's address.
    const loc = out.get("location");
    if (loc?.startsWith("/") && !loc.startsWith("//")) out.set("location", `${prefix}${loc}`);
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return text(502, "The bot isn't answering on its web port. Is it running, and listening on 0.0.0.0 at the port in the PORT variable?");
  }
});

botWebRoutes.all("/:uuid", (c) => c.redirect(`/b/${c.req.param("uuid")}/`, 301));
