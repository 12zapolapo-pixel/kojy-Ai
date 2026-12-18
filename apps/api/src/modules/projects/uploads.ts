/**
 * POST /uploads/zip — a bot's .zip (up to 200 MB) streamed straight to disk.
 *
 * Big zips can't go through tRPC: base64 in JSON would hold ~3× the file in
 * the API's memory. So the website sends the raw file here first (signed in
 * with the same Bearer token), gets an upload id back, and then calls
 * projects.uploadZip({ id, uploadId }), which does every permission check and
 * unpacks the file from disk (extractZipFile, streaming).
 *
 * The file is checked as it arrives: over the limit the request stops at once,
 * and it must start like a zip. Each upload belongs to the user who sent it
 * (the id starts with their user id). Unclaimed uploads are deleted after an
 * hour, and a user can have only a few waiting at once.
 * OWNERSHIP: apps/api
 */
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono, type Context } from "hono";
import { MAX_STREAM_UPLOAD_BYTES, freeDiskBytes } from "@kojyai/shared/projects";
import { createContext } from "../../trpc.js";

export const UPLOAD_DIR = path.resolve(process.env.KOJY_UPLOAD_DIR || path.join(tmpdir(), "kojy-uploads"));
const MAX_WAITING_PER_USER = 3;
const KEEP_MS = 60 * 60 * 1000;
const ID = /^(\d+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const fileOf = (id: string) => path.join(UPLOAD_DIR, `${id}.zip`);

/** The file of an upload made by this user, or null (wrong user, unknown or expired id). */
export function uploadedZip(id: string, userId: number): string | null {
  const m = ID.exec(id);
  if (!m || Number(m[1]) !== userId) return null;
  const file = fileOf(id);
  return existsSync(file) ? file : null;
}

export function discardUpload(id: string): void {
  if (ID.test(id)) rmSync(fileOf(id), { force: true });
}

/** Removes uploads older than an hour (unfinished ones after 10 minutes) and returns this user's waiting uploads, oldest first. */
function sweep(userId: number): string[] {
  mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  const mine: { file: string; at: number }[] = [];
  for (const name of readdirSync(UPLOAD_DIR)) {
    const file = path.join(UPLOAD_DIR, name);
    let at: number;
    try { at = statSync(file).mtimeMs; } catch { continue; }
    const unfinished = name.endsWith(".part");
    if (Date.now() - at > (unfinished ? 10 * 60 * 1000 : KEEP_MS)) { rmSync(file, { force: true }); continue; }
    if (!unfinished && name.startsWith(`${userId}-`)) mine.push({ file, at });
  }
  return mine.sort((a, b) => a.at - b.at).map((m) => m.file);
}

/** The routes; `clientIp` is the API's own trusted-proxy-aware address helper. */
export function uploadRoutes(clientIp: (c: Context) => string): Hono {
  const routes = new Hono();
  routes.post("/zip", (c) => receiveZip(c, clientIp(c)));
  return routes;
}

async function receiveZip(c: Context, ip: string): Promise<Response> {
  const ctx = await createContext({ req: c.req.raw, ip } as Parameters<typeof createContext>[0]).catch(() => null);
  if (!ctx?.user) return c.json({ error: "Sign in to upload." }, 401);
  const limitMb = Math.round(MAX_STREAM_UPLOAD_BYTES / 1024 / 1024);
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_STREAM_UPLOAD_BYTES) return c.json({ error: `That zip is over ${limitMb} MB.` }, 413);
  const body = c.req.raw.body;
  if (!body) return c.json({ error: "No file was sent." }, 400);

  const waiting = sweep(ctx.user.id);
  // Only the newest few are kept: an older one nobody used is dropped.
  for (const old of waiting.slice(0, Math.max(0, waiting.length - (MAX_WAITING_PER_USER - 1)))) rmSync(old, { force: true });
  if (freeDiskBytes(UPLOAD_DIR) < (declared || MAX_STREAM_UPLOAD_BYTES) + 1024 * 1024 * 1024) {
    return c.json({ error: "The server is low on disk space, so uploads are paused. Ask the site owner to free up or add disk space." }, 507);
  }

  const id = `${ctx.user.id}-${randomUUID()}`;
  const part = `${fileOf(id)}.part`;
  const out = createWriteStream(part, { mode: 0o600 });
  let size = 0;
  let head: Buffer = Buffer.alloc(0);
  const fail = (status: 400 | 413 | 500, error: string) => { out.destroy(); rmSync(part, { force: true }); return c.json({ error }, status); };
  try {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_STREAM_UPLOAD_BYTES) { await reader.cancel().catch(() => undefined); return fail(413, `That zip is over ${limitMb} MB.`); }
      if (head.length < 4) {
        head = Buffer.concat([head, Buffer.from(value.subarray(0, 4))]);
        if (head.length >= 4 && head.readUInt32LE(0) !== 0x04034b50) { await reader.cancel().catch(() => undefined); return fail(400, "That file isn't a .zip."); }
      }
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => { out.once("error", reject); out.end(() => resolve()); });
  } catch {
    return fail(500, "The upload was cut off. Try again.");
  }
  if (size < 22) return fail(400, "That file isn't a .zip.");
  renameSync(part, fileOf(id));
  return c.json({ uploadId: id, bytes: size });
}
