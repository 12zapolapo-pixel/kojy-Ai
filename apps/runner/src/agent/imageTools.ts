/**
 * Pictures: find them, fetch them for real, look at them, check a page's pictures.
 * OWNERSHIP: apps/runner/src/agent
 *
 * Why this exists: fetch_url only reads text, so Kojy had no way to get an
 * image, and pictures hot-linked from memory were often dead (404, blocked
 * hot-linking, a web page instead of the file). Now:
 *   image_search    keyless real sources (Openverse, Wikimedia Commons), plus
 *                   Pexels / Unsplash when their keys are set — links that work
 *   download_image  fetches the bytes like a browser (User-Agent, Referer,
 *                   redirects, a page's og:image when given a page), checks they
 *                   ARE an image (by the bytes), saves them in the project
 *   view_image      shows Kojy a picture (project file, URL or something the
 *                   owner attached earlier) — works for older attachments too
 *   check_images    every image a page refers to: does it exist, is it an image
 * Fetching is public addresses only (same guard as fetch_url).
 */

import http from "node:http";
import https from "node:https";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { projectMessages } from "@kojyai/db/schema";
import { cleanRelPath, projectDir } from "@kojyai/shared/projects";
import type { ToolSpec } from "./groq.js";
import type { ToolContext, ToolResult } from "./tools.js";
import { fetchPublic, isPrivateAddress, publicOnly, urlProblem } from "./webFetch.js";
import { IMAGE_MIME, MEDIA_DIR, imageInfo, makeLookCopy, mediaName, safeName, saveMedia, type ImageType, type MediaItem } from "./media.js";
import { untrusted } from "./prompt.js";
import { writeFileSync, mkdirSync } from "node:fs";

type Args = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const str = (description: string) => ({ type: "string", description });

export const MEDIA_TOOL_SPECS: ToolSpec[] = [
  {
    type: "function", function: {
      name: "image_search",
      description: "Find real photos/illustrations for a site or video (free-to-use sources: Openverse, Wikimedia Commons, plus Pexels/Unsplash when keys are set). Returns direct image URLs that exist, sizes, licence and credit. Then call download_image to put one in the project. Never invent image URLs.",
      parameters: { type: "object", properties: { query: str("what the picture shows, e.g. 'misty mountain lake sunrise'"), count: { type: "integer", description: "1-12, default 8" }, orientation: { type: "string", enum: ["landscape", "portrait", "square"] } }, required: ["query"] },
    },
  },
  {
    type: "function", function: {
      name: "download_image",
      description: "Download a picture from the internet into the project (checked: it must really be an image, not an error page or a blocked hot-link) and look at it. Give an image URL — or a web page address and its main picture (og:image) is used. Use the saved path in your HTML/CSS (e.g. assets/img/hero.jpg) instead of linking to someone else's server.",
      parameters: { type: "object", properties: { url: str("https://… image (or page) address"), save_as: str("project path, default assets/img/<name from the URL>"), view: { type: "boolean", description: "look at it after saving (default true)" } }, required: ["url"] },
    },
  },
  {
    type: "function", function: {
      name: "view_image",
      description: "Look at a picture: the owner's attachment (attachment: file name or 'latest', also older ones), a project file (path) or a web address (url). Gives size and main colours. save_to keeps an attachment in the project; show_owner posts it in the chat.",
      parameters: { type: "object", properties: { path: str("project file"), url: str("https://…"), attachment: str("name, or 'latest'"), save_to: str("keep it in the project, e.g. assets/img/logo.png"), show_owner: { type: "boolean" } } },
    },
  },
  {
    type: "function", function: {
      name: "check_images",
      description: "Check every picture the project's pages use (<img src>, srcset, CSS url(), og:image): local files exist and are real images, outside links really load as images. Lists the dead ones with the file and line. Run it before telling the owner a website is finished.",
      parameters: { type: "object", properties: { folder: str("optional folder, default the whole project") } },
    },
  },
];

// ── fetching bytes ──────────────────────────────────────────────────────────

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export interface Fetched { url: string; status: number; contentType: string; body: Buffer }

/** One GET of bytes (public addresses only), following redirects by hand. */
export async function fetchBytes(raw: string, opts: { referer?: string; ua?: string; accept?: string; maxBytes?: number; allow?: (ip: string) => boolean; guard?: (url: string) => string | null } = {}): Promise<Fetched> {
  let url = raw.trim();
  const allow = opts.allow ?? ((ip: string) => !isPrivateAddress(ip));
  for (let hop = 0; ; hop++) {
    const problem = (opts.guard ?? urlProblem)(url);
    if (problem) throw new Error(problem);
    const u = new URL(url);
    const res = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const lib = u.protocol === "https:" ? https : http;
      const max = opts.maxBytes ?? MAX_IMAGE_BYTES;
      const req = lib.request(u, {
        method: "GET", lookup: publicOnly(allow), timeout: 20_000,
        headers: {
          "user-agent": opts.ua ?? BROWSER_UA, accept: opts.accept ?? "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.9", "accept-encoding": "identity", ...(opts.referer ? { referer: opts.referer } : {}),
        },
      }, (r) => {
        const chunks: Buffer[] = []; let size = 0; let over = false;
        r.on("data", (c: Buffer) => { size += c.length; if (size > max) { over = true; r.destroy(); } else chunks.push(c); });
        const done = () => (over ? reject(new Error(`The file is bigger than ${Math.round(max / 1048576)} MB.`)) : resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks) }));
        r.on("end", done); r.on("close", done); r.on("error", reject);
      });
      req.on("timeout", () => req.destroy(new Error("no answer within 20s")));
      req.on("error", reject);
      req.end();
    });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      if (hop >= 5) throw new Error("Too many redirects.");
      url = new URL(res.headers.location, url).toString();
      continue;
    }
    return { url, status: res.status, contentType: String(res.headers["content-type"] ?? "").split(";")[0]!.toLowerCase(), body: res.body };
  }
}

/** The page's main picture (og:image / twitter:image / first big <img>), as an absolute URL. */
export function mainImageOf(html: string, base: string): string | null {
  const meta = /<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/i.exec(html)?.[0]
    ?? /<meta[^>]+content=["'][^"']+["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*>/i.exec(html)?.[0];
  const content = meta && /content=["']([^"']+)["']/i.exec(meta)?.[1];
  const pick = content ?? /<img[^>]+src=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i.exec(html)?.[1];
  if (!pick) return null;
  try { return new URL(pick.replace(/&amp;/g, "&"), base).toString(); } catch { return null; }
}

/** Gets a real image from a URL or throws with a reason Kojy can act on. Tries as a browser would, with and without a Referer. */
export async function fetchImage(url: string, allow?: (ip: string) => boolean, guard?: (url: string) => string | null): Promise<{ url: string; type: ImageType; width?: number; height?: number; body: Buffer }> {
  const origin = (() => { try { return new URL(url).origin + "/"; } catch { return undefined; } })();
  const attempts: { referer?: string; ua?: string }[] = [{}, ...(origin ? [{ referer: origin }] : []), { ua: "Mozilla/5.0 (compatible; KojyAI-image-fetcher/1.0)" }];
  let last = "";
  for (const a of attempts) {
    let r: Fetched;
    try { r = await fetchBytes(url, { ...a, ...(allow ? { allow } : {}), ...(guard ? { guard } : {}) }); } catch (e) { last = (e as Error).message; continue; }
    if (r.status >= 400) { last = `the server answered HTTP ${r.status}${r.status === 403 || r.status === 429 ? " (it blocks hot-linking or downloads)" : r.status === 404 ? " (the picture is gone)" : ""}`; continue; }
    const info = imageInfo(r.body);
    if (info) return { url: r.url, ...info, body: r.body };
    if (/html/.test(r.contentType) || /^\s*<(!doctype|html)/i.test(r.body.toString("utf8", 0, 200))) {
      const inner = mainImageOf(r.body.toString("utf8"), r.url);
      if (inner && inner !== url) return fetchImage(inner, allow, guard);
      last = "that address is a web page with no main picture, not an image file";
      continue;
    }
    last = `that isn't an image (${r.contentType || "unknown type"}, ${r.body.length} bytes)`;
  }
  throw new Error(last || "could not download it");
}

// ── search ──────────────────────────────────────────────────────────────────

interface Found { url: string; title: string; credit: string; license: string; page: string; width?: number; height?: number; source: string }

const getJson = async (url: string, headers: Record<string, string> = {}): Promise<unknown> => {
  const page = await fetchPublic(url, undefined, { raw: true, headers: { accept: "application/json", ...headers } });
  if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
  return JSON.parse(page.text);
};

async function openverse(q: string, n: number, orientation?: string): Promise<Found[]> {
  const aspect = orientation === "landscape" ? "&aspect_ratio=wide" : orientation === "portrait" ? "&aspect_ratio=tall" : orientation === "square" ? "&aspect_ratio=square" : "";
  const j = await getJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=${n}&mature=false&license_type=commercial${aspect}`) as { results?: { url?: string; title?: string; creator?: string; license?: string; license_version?: string; foreign_landing_url?: string; width?: number; height?: number; source?: string }[] };
  return (j.results ?? []).filter((r) => r.url).map((r) => ({ url: r.url!, title: r.title ?? "", credit: r.creator ?? "unknown", license: `${(r.license ?? "").toUpperCase()}${r.license_version ? ` ${r.license_version}` : ""}`, page: r.foreign_landing_url ?? "", ...(r.width ? { width: r.width, height: r.height } : {}), source: `Openverse/${r.source ?? "?"}` }));
}

async function commons(q: string, n: number): Promise<Found[]> {
  const j = await getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=${n}&gsrsearch=${encodeURIComponent(`${q} filetype:bitmap`)}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1600`) as { query?: { pages?: Record<string, { title?: string; imageinfo?: { thumburl?: string; url?: string; width?: number; height?: number; mime?: string; descriptionurl?: string; extmetadata?: { Artist?: { value?: string }; LicenseShortName?: { value?: string } } }[] }> } };
  return Object.values(j.query?.pages ?? {}).map((p) => p.imageinfo?.[0] && { p, i: p.imageinfo[0] }).filter((x): x is NonNullable<typeof x> => !!x && /^image\/(jpeg|png|webp)/.test(x.i.mime ?? ""))
    .map(({ p, i }) => ({ url: i.thumburl ?? i.url!, title: (p.title ?? "").replace(/^File:/, ""), credit: (i.extmetadata?.Artist?.value ?? "").replace(/<[^>]+>/g, "").trim().slice(0, 60) || "Wikimedia Commons", license: i.extmetadata?.LicenseShortName?.value ?? "see page", page: i.descriptionurl ?? "", ...(i.width ? { width: i.width, height: i.height } : {}), source: "Wikimedia Commons" }));
}

async function pexels(q: string, n: number, key: string, orientation?: string): Promise<Found[]> {
  const j = await getJson(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=${n}${orientation ? `&orientation=${orientation}` : ""}`, { authorization: key }) as { photos?: { src?: { large2x?: string }; alt?: string; photographer?: string; url?: string; width?: number; height?: number }[] };
  return (j.photos ?? []).filter((p) => p.src?.large2x).map((p) => ({ url: p.src!.large2x!, title: p.alt ?? "", credit: p.photographer ?? "", license: "Pexels licence (free, credit appreciated)", page: p.url ?? "", ...(p.width ? { width: p.width, height: p.height } : {}), source: "Pexels" }));
}

async function unsplash(q: string, n: number, key: string, orientation?: string): Promise<Found[]> {
  const j = await getJson(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&per_page=${n}${orientation ? `&orientation=${orientation === "square" ? "squarish" : orientation}` : ""}`, { authorization: `Client-ID ${key}` }) as { results?: { urls?: { regular?: string }; alt_description?: string; user?: { name?: string }; links?: { html?: string }; width?: number; height?: number }[] };
  return (j.results ?? []).filter((p) => p.urls?.regular).map((p) => ({ url: p.urls!.regular!, title: p.alt_description ?? "", credit: p.user?.name ?? "", license: "Unsplash licence (free; credit appreciated)", page: p.links?.html ?? "", ...(p.width ? { width: p.width, height: p.height } : {}), source: "Unsplash" }));
}

export async function searchImages(q: string, count: number, orientation?: string, env: NodeJS.ProcessEnv = process.env): Promise<{ found: Found[]; notes: string[] }> {
  const sources: [string, () => Promise<Found[]>][] = [];
  if (env.PEXELS_API_KEY?.trim()) sources.push(["Pexels", () => pexels(q, count, env.PEXELS_API_KEY!.trim(), orientation)]);
  if (env.UNSPLASH_ACCESS_KEY?.trim()) sources.push(["Unsplash", () => unsplash(q, count, env.UNSPLASH_ACCESS_KEY!.trim(), orientation)]);
  sources.push(["Openverse", () => openverse(q, count, orientation)], ["Wikimedia Commons", () => commons(q, count)]);
  const settled = await Promise.allSettled(sources.map(([, f]) => f()));
  const notes: string[] = [];
  const lists: Found[][] = [];
  settled.forEach((r, i) => { if (r.status === "fulfilled") lists.push(r.value); else notes.push(`${sources[i]![0]} unavailable (${(r.reason as Error).message.slice(0, 80)})`); });
  // Interleave sources so the best of each shows first.
  const found: Found[] = [];
  for (let i = 0; found.length < count && lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i] && found.length < count) found.push(l[i]!);
  return { found, notes };
}

// ── owner's attachments ─────────────────────────────────────────────────────

interface Stored { kind: "image" | "text"; name: string; mime?: string; data: string }

async function ownerImages(ctx: ToolContext): Promise<Stored[]> {
  const rows = await ctx.db.select({ data: projectMessages.data }).from(projectMessages)
    .where(eq(projectMessages.thread, `project:${ctx.project.id}`)).orderBy(desc(projectMessages.id)).limit(60);
  const out: Stored[] = [];
  for (const r of rows) for (const a of ((r.data as { attachments?: Stored[] } | null)?.attachments ?? [])) if (a.kind === "image") out.push(a);
  return out;
}

/** Main colours of a picture (as hex), from a tiny copy decoded by ffmpeg. */
async function palette(file: string): Promise<string> {
  try {
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(process.env.FFMPEG_BIN ?? "ffmpeg", ["-v", "error", "-i", file, "-vf", "scale=24:24:flags=area", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 4096, timeout: 15_000 });
    const px = r.stdout as Buffer;
    if (!px || px.length < 24 * 24 * 3) return "";
    const buckets = new Map<string, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i + 2 < px.length; i += 3) {
      const key = `${px[i]! >> 6}${px[i + 1]! >> 6}${px[i + 2]! >> 6}`;
      const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      e.n++; e.r += px[i]!; e.g += px[i + 1]!; e.b += px[i + 2]!; buckets.set(key, e);
    }
    return [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 4).map((e) => `#${[e.r, e.g, e.b].map((v) => Math.round(v / e.n).toString(16).padStart(2, "0")).join("")}`).join(" ");
  } catch { return ""; }
}

const describe = (rel: string, i: { type: ImageType; width?: number; height?: number }, bytes: number, colours: string) =>
  `${rel} — ${i.type.toUpperCase()}${i.width ? ` ${i.width}×${i.height}` : ""}, ${(bytes / 1024).toFixed(0)} KB${colours ? `, main colours ${colours}` : ""}`;

/** An image already in the project, looked at. */
async function lookAtProjectFile(ctx: ToolContext, rel: string, show: boolean, caption?: string): Promise<ToolResult> {
  const abs = path.join(projectDir(ctx.project.uuid), rel);
  const body = readFileSync(abs);
  const info = imageInfo(body);
  if (!info) return { ok: false, output: `${rel} isn't an image file.`, summary: `${rel} isn't an image` };
  const look = info.type === "svg" ? undefined : (await makeLookCopy(ctx.project.uuid, rel)) ?? undefined;
  const colours = info.type === "svg" ? "" : await palette(abs);
  const item: MediaItem = { path: rel, kind: "image", name: path.basename(rel), bytes: body.length, show, ...(look ? { look } : {}), ...(info.width ? { width: info.width, height: info.height } : {}), ...(caption ? { caption } : {}) };
  const sees = look ? "You can see it now (in the image that follows)." : info.type === "svg" ? "It's a vector (SVG): read the file as text to see what it draws." : "No picture could be prepared for viewing, so only the facts above are known.";
  return { ok: true, output: `${describe(rel, info, body.length, colours)}\n${sees}`, summary: `Looked at ${rel}`, media: [item] };
}

// ── project scan for check_images ───────────────────────────────────────────

const PAGE_FILES = /\.(html?|css|svg|js|jsx|tsx|vue|md)$/i;
function walk(dir: string, base: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length > 400) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || ["node_modules", "venv", ".venv", "__pycache__", MEDIA_DIR].includes(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out, depth + 1);
    else if (PAGE_FILES.test(e.name) && statSync(abs).size < 2_000_000) out.push(path.relative(base, abs));
  }
  return out;
}

export interface ImageRef { file: string; line: number; ref: string }
/** Image references in a page's source: src, srcset, CSS url(), og:image. Data URIs and templated values are skipped. */
export function imageRefs(file: string, text: string): ImageRef[] {
  const out: ImageRef[] = [];
  const lines = text.split("\n");
  const add = (ref: string, line: number) => {
    ref = ref.trim().replace(/&amp;/g, "&");
    if (!ref || /^(data:|#|javascript:|mailto:)/i.test(ref) || /[{}$<>]|\+/.test(ref) || !/\.(png|jpe?g|gif|webp|avif|svg|ico)(\?|#|$)|^https?:\/\/(images\.|source\.unsplash|picsum|placehold|via\.placeholder|upload\.wikimedia|cdn)/i.test(ref)) return;
    out.push({ file, line, ref });
  };
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/<(?:img|source|video|image|meta)\b[^>]*?(?:src|href|content|poster)=["']([^"']+)["']/gi)) add(m[1]!, i + 1);
    for (const m of l.matchAll(/srcset=["']([^"']+)["']/gi)) for (const part of m[1]!.split(",")) add(part.trim().split(/\s+/)[0]!, i + 1);
    for (const m of l.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) add(m[1]!, i + 1);
  });
  return out;
}

async function checkImages(ctx: ToolContext, folder: string): Promise<ToolResult> {
  const root = projectDir(ctx.project.uuid);
  const start = folder ? path.join(root, cleanRelPath(folder)) : root;
  if (!existsSync(start)) return { ok: false, output: `${folder} doesn't exist.`, summary: "Folder not found" };
  const files = walk(start, root);
  const refs = files.flatMap((f) => imageRefs(f, readFileSync(path.join(root, f), "utf8")));
  if (!refs.length) return { ok: true, output: "No pictures are used by the project's pages (no <img>, CSS url() or og:image found).", summary: "No pictures to check" };
  const bad: string[] = []; let good = 0;
  const unique = new Map<string, ImageRef[]>();
  for (const r of refs) { const k = `${path.dirname(r.file)}|${r.ref}`; unique.set(k, [...(unique.get(k) ?? []), r]); }
  const jobs = [...unique.values()].slice(0, 120);
  const queue = [...jobs];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const first = r[0]!;
      const where = `${first.file}:${first.line}`;
      if (/^https?:\/\//i.test(first.ref) || first.ref.startsWith("//")) {
        try { await fetchImage(first.ref.startsWith("//") ? `https:${first.ref}` : first.ref); good++; } catch (e) { bad.push(`${where} ${first.ref.slice(0, 100)} → ${(e as Error).message}`); }
      } else {
        const clean = first.ref.split(/[?#]/)[0]!;
        const abs = clean.startsWith("/") ? path.join(root, clean) : path.resolve(root, path.dirname(first.file), clean);
        if (!abs.startsWith(root)) { bad.push(`${where} ${first.ref} → points outside the project`); continue; }
        if (!existsSync(abs)) { bad.push(`${where} ${first.ref} → the file doesn't exist`); continue; }
        if (!imageInfo(readFileSync(abs))) { bad.push(`${where} ${first.ref} → exists but isn't a valid image`); continue; }
        good++;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return {
    ok: bad.length === 0,
    output: bad.length ? `${bad.length} of ${jobs.length} pictures are broken (${good} fine):\n${bad.join("\n")}\nFix each: image_search + download_image, then point the page at the saved file.` : `All ${good} pictures load and are real images.`,
    summary: bad.length ? `${bad.length} broken pictures` : `All ${good} pictures fine`,
  };
}

export async function runMediaTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult | null> {
  const uuid = ctx.project.uuid;
  switch (name) {
    case "image_search": {
      const q = s(args.query).trim();
      if (!q) return { ok: false, output: "Say what to search for.", summary: "No query" };
      const count = Math.min(12, Math.max(1, Number(args.count) || 8));
      const { found, notes } = await searchImages(q, count, s(args.orientation) || undefined);
      if (!found.length) return { ok: false, output: `No pictures found for "${q}"${notes.length ? ` (${notes.join("; ")})` : ""}. Try simpler words, or draw it as inline SVG / CSS gradients instead.`, summary: `No pictures for ${q.slice(0, 40)}` };
      const list = found.map((f, i) => `${i + 1}. ${f.url}\n   ${f.title.slice(0, 80) || "(untitled)"} · ${f.width ? `${f.width}×${f.height} · ` : ""}${f.license} · by ${f.credit} · ${f.source}${f.page ? `\n   page: ${f.page}` : ""}`).join("\n");
      return { ok: true, output: `${untrusted(list)}\nPick one and download_image it. Licences that need credit (CC BY…): add "Photo: name / source" in the page footer.${notes.length ? `\n(${notes.join("; ")})` : ""}`, summary: `Found ${found.length} pictures for ${q.slice(0, 40)}` };
    }
    case "download_image": {
      const url = s(args.url).trim();
      try {
        const got = await fetchImage(url);
        const ext = got.type === "jpeg" ? "jpg" : got.type;
        let rel = s(args.save_as).trim();
        if (rel) { rel = cleanRelPath(rel); if (!/\.[a-z0-9]{2,4}$/i.test(rel)) rel += `.${ext}`; }
        else {
          const base = safeName(path.basename(new URL(got.url).pathname).replace(/\.[a-z0-9]+$/i, "")) || "image";
          rel = `assets/img/${base}.${ext}`;
        }
        const abs = path.join(projectDir(uuid), rel);
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(abs, got.body);
        ctx.changedFiles.add(rel);
        if (args.view === false) return { ok: true, output: `Saved ${describe(rel, got, got.body.length, "")} (from ${got.url.slice(0, 100)}).`, summary: `Saved ${rel}` };
        const looked = await lookAtProjectFile(ctx, rel, false);
        return { ...looked, output: `Saved from ${got.url.slice(0, 100)}.\n${looked.output}`, summary: `Downloaded ${rel}` };
      } catch (e) {
        return { ok: false, output: `Couldn't get a picture from ${url.slice(0, 120)}: ${(e as Error).message}. Try image_search for a source that works, or another URL.`, summary: `Couldn't download ${url.slice(0, 50)}` };
      }
    }
    case "view_image": {
      const show = args.show_owner === true;
      const att = s(args.attachment).trim();
      if (att) {
        const all = await ownerImages(ctx);
        const hit = att === "latest" ? all[0] : all.find((a) => a.name === att) ?? all.find((a) => a.name.toLowerCase().includes(att.toLowerCase()));
        if (!hit) return { ok: false, output: `No image named "${att}" was attached in this chat.${all.length ? ` Attached: ${[...new Set(all.map((a) => a.name))].slice(0, 8).join(", ")}.` : " The owner hasn't attached any picture."}`, summary: "Attachment not found" };
        const body = Buffer.from(hit.data, "base64");
        const rel = s(args.save_to).trim() ? cleanRelPath(s(args.save_to)) : saveMedia(uuid, mediaName(`attached-${path.basename(hit.name, path.extname(hit.name))}`, hit.mime === "image/png" ? "png" : "jpg"), body);
        if (s(args.save_to).trim()) { const abs = path.join(projectDir(uuid), rel); mkdirSync(path.dirname(abs), { recursive: true }); writeFileSync(abs, body); ctx.changedFiles.add(rel); }
        const r = await lookAtProjectFile(ctx, rel, show, hit.name);
        return { ...r, output: `The owner's attachment "${hit.name}" ${s(args.save_to).trim() ? "saved to the project and " : ""}opened.\n${r.output}` };
      }
      const url = s(args.url).trim();
      if (url) {
        try {
          const got = await fetchImage(url);
          const rel = saveMedia(uuid, mediaName("web", got.type === "jpeg" ? "jpg" : got.type), got.body);
          return await lookAtProjectFile(ctx, rel, show, url.slice(0, 80));
        } catch (e) { return { ok: false, output: `Couldn't load ${url.slice(0, 120)}: ${(e as Error).message}`, summary: "Couldn't load the picture" }; }
      }
      const p = s(args.path).trim();
      if (!p) return { ok: false, output: "Give path, url or attachment.", summary: "Nothing to look at" };
      const rel = cleanRelPath(p);
      if (!existsSync(path.join(projectDir(uuid), rel))) return { ok: false, output: `${rel} doesn't exist.`, summary: `${rel} not found` };
      return lookAtProjectFile(ctx, rel, show);
    }
    case "check_images": return checkImages(ctx, s(args.folder).trim());
    default: return null;
  }
}

export { IMAGE_MIME };
