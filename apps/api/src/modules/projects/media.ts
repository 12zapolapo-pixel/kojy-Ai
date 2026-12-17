/**
 * /media/<bot uuid>?p=<file>&exp=&sig= — the pictures and videos Kojy made for
 * a bot's owner (screenshots, rendered videos), shown in the chat. The link is
 * signed (see @kojyai/shared/crypto mediaToken): no sign-in token is needed or
 * sent, only an unexpired link made by the API for someone who may read the chat.
 *
 * Only image and video files inside the project folder are served (the path
 * goes through the same guard as the code editor: no `..`, no symlinks out),
 * with `nosniff` and a sandboxing CSP so a file can never run as a page.
 * Range requests work, so videos can be scrubbed.
 * OWNERSHIP: apps/api
 */
import { Hono } from "hono";
import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { checkMediaLink } from "@kojyai/shared/crypto";
import { ProjectFileError, resolveInside } from "@kojyai/shared/projects";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", mp4: "video/mp4", webm: "video/webm" };

export const mediaRoutes = new Hono();

mediaRoutes.get("/:uuid", (c) => {
  const uuid = c.req.param("uuid");
  const rel = c.req.query("p") ?? "";
  const type = TYPES[rel.split(".").pop()?.toLowerCase() ?? ""];
  if (!UUID.test(uuid) || !rel || !type || !checkMediaLink(uuid, rel, c.req.query("exp"), c.req.query("sig"))) return c.text("Not found.", 404);
  let file: string;
  let size: number;
  try { file = resolveInside(uuid, rel); const st = statSync(file); if (!st.isFile()) throw new Error("x"); size = st.size; }
  catch (e) { return c.text(e instanceof ProjectFileError ? "Not found." : "Not found.", 404); }

  const headers: Record<string, string> = {
    "content-type": type, "accept-ranges": "bytes", "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'", "cache-control": "private, max-age=3600", "cross-origin-resource-policy": "same-origin",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start); end = Math.min(size - 1, end);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { status: 200, headers: { ...headers, "content-length": String(size) } });
});
