/**
 * Pictures and videos Kojy makes or reads: where they're kept, what they are
 * (sniffed from the bytes, never from a file name or a server's say-so), and
 * how they're shrunk for an AI that looks at them.
 * OWNERSHIP: apps/runner/src/agent
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectDir } from "@kojyai/shared/projects";

export const MEDIA_DIR = "kojy_media";
/** Everything Kojy saves for one project stays under this size (oldest go first). */
const MEDIA_BUDGET = 400 * 1024 * 1024;

export interface MediaItem {
  /** Path inside the project, e.g. kojy_media/shot-1.png. */
  path: string;
  kind: "image" | "video";
  name: string;
  width?: number;
  height?: number;
  bytes: number;
  seconds?: number;
  /** Shown to the owner in the chat. */
  show: boolean;
  /** Shown to Kojy itself (it looks at it), when an AI that can see is set up. Path of a small copy. */
  look?: string;
  caption?: string;
}

export type ImageType = "png" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" | "ico";
export const IMAGE_MIME: Record<ImageType, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon" };

/** What an image really is, and its size, from the first bytes. null: not an image. */
export function imageInfo(b: Buffer): { type: ImageType; width?: number; height?: number } | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.toString("ascii", 12, 16) === "IHDR") return { type: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: "jpeg", height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return { type: "jpeg" };
  }
  if (b.toString("ascii", 0, 3) === "GIF") return { type: "gif", width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const k = b.toString("ascii", 12, 16);
    if (k === "VP8X" && b.length >= 30) return { type: "webp", width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (k === "VP8 " && b.length >= 30) return { type: "webp", width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (k === "VP8L" && b.length >= 25) { const v = b.readUInt32LE(21); return { type: "webp", width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    return { type: "webp" };
  }
  if (b.toString("ascii", 4, 12) === "ftypavif" || b.toString("ascii", 4, 12) === "ftypavis") return { type: "avif" };
  if (b[0] === 0x42 && b[1] === 0x4d && b.length > 26) return { type: "bmp", width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)) };
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return { type: "ico" };
  const head = b.toString("utf8", 0, Math.min(b.length, 1024)).toLowerCase();
  if (/<svg[\s>]/.test(head) && !/<script/i.test(b.toString("utf8", 0, Math.min(b.length, 200_000)))) return { type: "svg" };
  return null;
}

export const safeName = (n: string) => n.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[.-]+/, "").replace(/-{2,}/g, "-").slice(0, 60) || "file";

/** A new, unique file name under kojy_media. */
export function mediaName(prefix: string, ext: string): string {
  return `${safeName(prefix)}-${new Date().toISOString().slice(5, 19).replace(/[-:T]/g, "")}-${Math.random().toString(36).slice(2, 5)}.${ext}`;
}

/** Writes bytes under the project's kojy_media folder; returns the project path. Old files are pruned to stay in budget. */
export function saveMedia(uuid: string, name: string, data: Buffer | string): string {
  const dir = path.join(projectDir(uuid), MEDIA_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), data);
  pruneMedia(dir);
  return `${MEDIA_DIR}/${name}`;
}

function pruneMedia(dir: string): void {
  try {
    const files = readdirSync(dir).map((f) => ({ f, s: statSync(path.join(dir, f)) })).filter((x) => x.s.isFile()).sort((a, b) => a.s.mtimeMs - b.s.mtimeMs);
    let total = files.reduce((n, x) => n + x.s.size, 0);
    for (const x of files) {
      if (total <= MEDIA_BUDGET) break;
      rmSync(path.join(dir, x.f), { force: true });
      total -= x.s.size;
    }
  } catch { /* pruning is best-effort */ }
}

/** Runs ffmpeg; resolves with its stderr tail, rejects on a non-zero exit. */
export function ffmpeg(args: string[], opts: { input?: AsyncIterable<Buffer>; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_BIN ?? "ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { stdio: [opts.input ? "pipe" : "ignore", "ignore", "pipe"] });
    let err = "";
    // Once ffmpeg is gone (finished, failed, missing or killed) the frames stop being made.
    let ended = false;
    p.stderr!.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg took too long and was stopped.")); }, opts.timeoutMs ?? 300_000);
    p.on("error", (e) => { ended = true; clearTimeout(timer); reject(new Error(`ffmpeg isn't available: ${e.message}`)); });
    p.on("close", (code) => { ended = true; clearTimeout(timer); if (code === 0) resolve(err); else reject(new Error(`ffmpeg failed: ${err.trim().split("\n").slice(-3).join(" ")}`)); });
    if (opts.input) {
      p.stdin!.on("error", () => undefined);
      // Never let a failure while making frames (e.g. the browser closed after
      // ffmpeg stopped) escape: unhandled, it ended the whole runner and every bot.
      void (async () => {
        try {
          for await (const chunk of opts.input!) {
            if (ended) break;
            if (!p.stdin!.write(chunk)) await new Promise<void>((r) => { p.stdin!.once("drain", () => r()); p.once("close", () => r()); });
          }
        } catch (e) {
          if (!ended) { p.kill("SIGKILL"); reject(new Error(`Making the video's frames failed: ${(e as Error).message}`)); }
        } finally {
          try { p.stdin!.end(); } catch { /* already closed */ }
        }
      })();
    }
  });
}

/** ffmpeg's stderr (not just errors) for analysis filters. */
export function ffmpegReport(args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn(process.env.FFMPEG_BIN ?? "ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-60_000); });
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", () => { clearTimeout(timer); resolve(""); });
    p.on("close", () => { clearTimeout(timer); resolve(err); });
  });
}

/**
 * A small JPEG copy for an AI to look at (longest side ≤ 1568 px, taller
 * pages cut into a readable strip: width ≤ 1568, height ≤ 4000). Returns the
 * project path of the copy, or null when ffmpeg can't make one.
 */
export async function makeLookCopy(uuid: string, rel: string): Promise<string | null> {
  const src = path.join(projectDir(uuid), rel);
  if (!existsSync(src)) return null;
  const name = mediaName(`look-${path.basename(rel, path.extname(rel))}`, "jpg");
  const out = path.join(projectDir(uuid), MEDIA_DIR, name);
  mkdirSync(path.dirname(out), { recursive: true });
  try {
    await ffmpeg(["-i", src, "-vf", "scale='min(1568,iw)':'min(4000,ih*min(1568,iw)/iw)':force_original_aspect_ratio=decrease:flags=lanczos", "-frames:v", "1", "-q:v", "3", out], { timeoutMs: 30_000 });
    return `${MEDIA_DIR}/${name}`;
  } catch { return null; }
}

export const dataUrl = (uuid: string, rel: string, mime = "image/jpeg") => `data:${mime};base64,${readFileSync(path.join(projectDir(uuid), rel)).toString("base64")}`;
