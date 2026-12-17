/**
 * Videos made with code, done properly.
 * OWNERSHIP: apps/runner/src/agent
 *
 * What was wrong: a video made by "run a script and hope" is real-time and
 * jerky, low resolution, linear motion, text that just appears, no check that
 * it looks right. Now:
 *   video_kit     writes a small motion toolkit (video/kit.js: timeline, easing,
 *                 text reveals, camera, counters) and a starter scene, with the
 *                 craft rules for a video that looks designed
 *   render_video  opens the scene in a real browser and renders it FRAME BY
 *                 FRAME (time is set, not waited for: no dropped frames), 1080p,
 *                 encodes with ffmpeg (H.264, bt709, faststart, optional music
 *                 with fades, optional motion blur), then checks the result
 *                 (black frames, frozen parts) and makes a contact sheet Kojy
 *                 looks at before it calls the video done
 * A scene is a web page. Time is driven by window.__seek(t) (the kit does it),
 * and plain CSS @keyframes / Web Animations are paused and set to the same time
 * automatically, so either way every frame is exact.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { cleanRelPath, projectDir } from "@kojyai/shared/projects";
import type { Page } from "playwright-core";
import type { ToolSpec } from "./groq.js";
import type { ToolContext, ToolResult } from "./tools.js";
import { BrowserUnavailable, withBrowser } from "./browser.js";
import { MEDIA_DIR, ffmpeg, ffmpegReport, mediaName, type MediaItem } from "./media.js";

type Args = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const str = (description: string) => ({ type: "string", description });

export const VIDEO_TOOL_SPECS: ToolSpec[] = [
  {
    type: "function", function: {
      name: "video_kit",
      description: "FIRST step of any video made with code (intro, ad, explainer, animated story, data video, social clip): writes video/kit.js (timeline, easing, text reveals, camera moves, counters) and a starter video/scene.html, and returns the rules that make a video look professionally made. Then write the scenes, render_video, and review the contact sheet.",
      parameters: { type: "object", properties: { reset: { type: "boolean", description: "overwrite video/scene.html with the starter (default: only if missing)" } } },
    },
  },
  {
    type: "function", function: {
      name: "video_frames",
      description: "Look at a video scene at chosen moments WITHOUT rendering the video (a few seconds): one picture of up to 12 frames, each labelled with its time. Use it on every transition and big move while building, to see what the viewer will see before render_video.",
      parameters: {
        type: "object", properties: {
          scene: str("project path of the scene page, default video/scene.html"),
          times: { type: "array", items: { type: "number" }, description: "seconds to look at, e.g. [0.5, 2.4, 2.6, 2.8, 5.6] (max 12)" },
          count: { type: "integer", description: "instead of times: this many frames spread over the whole scene (default 8, max 12)" },
          width: { type: "integer", description: "default 1920" }, height: { type: "integer", description: "default 1080 (1080×1920 for vertical)" },
        },
      },
    },
  },
  {
    type: "function", function: {
      name: "render_video",
      description: "Render a scene page (HTML that follows video_kit's contract) to an MP4: frame-exact, 1080p by default, H.264 with correct colours, optional music. Posts the video in the chat (show_owner) and returns a contact sheet of frames and automatic checks (black frames, frozen parts) that you MUST look at and fix before calling it done.",
      parameters: {
        type: "object", properties: {
          scene: str("project path of the scene page, default video/scene.html"),
          seconds: { type: "number", description: "length (default: the scene's own duration; max 60)" },
          fps: { type: "integer", description: "24, 30 (default) or 60" },
          width: { type: "integer", description: "default 1920" }, height: { type: "integer", description: "default 1080; use 1080×1920 for vertical (Shorts/Reels/TikTok)" },
          motion_blur: { type: "boolean", description: "smooth fast motion (renders 3× longer; videos up to 20s)" },
          audio: str("project path of a music/voice file to lay under the video (fades in and out)"),
          name: str("output name, e.g. intro (saved as kojy_media/intro-….mp4)"),
          show_owner: { type: "boolean", description: "post it in the chat (default true; false for a draft check)" },
          preview: { type: "boolean", description: "fast draft: 960×540, 24 fps — to check timing before the final render" },
        },
      },
    },
  },
];

/**
 * The kit's files: src/videokit/{kit.js,scene.html} (dist/videokit once built)
 * and anime.js 4 (MIT) from node_modules, copied into the project's video/
 * folder so a render needs no network.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
function kitFile(name: string): string {
  for (const dir of [path.join(here, "videokit"), path.join(here, "../videokit")]) {
    const f = path.join(dir, name);
    if (existsSync(f)) return readFileSync(f, "utf8");
  }
  throw new Error(`The video kit's ${name} is missing from this server.`);
}
function animeBundle(): string {
  const pkg = createRequire(import.meta.url).resolve("animejs/package.json");
  return readFileSync(path.join(path.dirname(pkg), "dist/bundles/anime.umd.min.js"), "utf8");
}
export const kitJs = () => kitFile("kit.js");
export const sceneHtml = () => kitFile("scene.html");

export const VIDEO_RULES = `MAKING THE VIDEO LOOK DESIGNED (follow these):
- Storyboard first (propose_plan): 3-6 shots, each ONE idea, 1.5-4 s; total 8-30 s unless asked. On-screen words: ≤ 7 per beat, big (≥ 6% of frame height), inside 6% safe margins.
- Structure: one <section class="shot"> per shot + kit.shots([...]) with real transitions (whip, flash, zoom, fade, dip, wipe) — never a long if/else on t.
- Depth: build each shot from 3-5 layers (sky, far, mid, subject, foreground fx) and move them with kit.parallax; something always moves (particles, sway, glow, slow push-in).
- Motion: anime.js timeline for one-off moves (eases 'outExpo', 'inOut', 'outBack'; anime.stagger(80) for groups); kit effects for continuous things. Never linear. Cloth, hair, flags, capes: kit.ribbon (it bends) — never shake a rigid shape. Organic wobble: kit.noise / kit.sway, never sin(t*growing).
- DRAWING: you can't see coordinates as you write them, so never draw detailed characters, faces or hands as raw SVG paths — they come out as blobs. Use bold simple shapes (silhouettes, back views, distant figures, symbols), real images (image_search + download_image into video/, check with view_image, cut-outs as separate layers), or ask the owner for artwork. Keep it graphic and confident rather than detailed and wrong.
- Palette + 1-2 real fonts from design_direction, consistent across shots. Real images get a slow push (scale 1→1.08).
- Rhythm: fast in (0.4-0.8 s), hold long enough to read (≥ 0.35 s per word), fast out. End on a clean card held ≥ 1 s. No dead frames at start or end.
- Only time drives the page: no setTimeout, requestAnimationFrame, Date.now or CSS transitions (CSS @keyframes are fine).
- CHECK before rendering: video_frames at the key moments (every transition, every big move) — look at them and fix; then render_video preview=true, look at its contact sheet, fix, then the final render.`;

// ── rendering ───────────────────────────────────────────────────────────────

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Sets every CSS/Web animation of the page to time t (ms) and runs the scene's own seek. */
async function seek(page: Page, t: number): Promise<void> {
  await page.evaluate(async (time) => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = time * 1000; }
    const w = window as unknown as { __seek?: (t: number) => Promise<void> | void };
    if (w.__seek) await w.__seek(time);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  }, t);
}

export interface RenderPlan { width: number; height: number; fps: number; seconds: number; sub: number; frames: number }

/** The size/length of a render, within what the server allows. */
export function planRender(a: { width?: number; height?: number; fps?: number; seconds?: number; sceneSeconds?: number; blur?: boolean; preview?: boolean }): RenderPlan | { error: string } {
  let width = even(a.width ?? 1920), height = even(a.height ?? 1080), fps = a.fps === 24 || a.fps === 60 ? a.fps : 30;
  if (a.preview) { const k = Math.min(1, 960 / Math.max(width, height)); width = even(width * k); height = even(height * k); fps = 24; }
  if (width * height > 2_100_000 || width < 160 || height < 160 || width > 3840 || height > 3840) return { error: "Size must be between 160 px and 1920×1080 (or 1080×1920) in pixels." };
  const seconds = Math.min(60, Math.max(0.5, a.seconds ?? a.sceneSeconds ?? 8));
  const sub = a.blur && !a.preview && seconds <= 20 ? 3 : 1;
  const frames = Math.round(seconds * fps);
  if (frames * sub > 2000) return { error: "That's too many frames for one render: shorten it, lower the fps, or turn motion_blur off." };
  return { width, height, fps, seconds, sub, frames };
}

async function* frames(page: Page, plan: RenderPlan): AsyncGenerator<Buffer> {
  const total = plan.frames * plan.sub;
  for (let i = 0; i < total; i++) {
    const t = i / (plan.fps * plan.sub);
    await seek(page, t);
    yield await page.screenshot({ type: "jpeg", quality: 95, animations: "allow", caret: "initial" });
  }
}

/** Black frames and frozen stretches, read from ffmpeg's own detectors. */
export async function checkVideo(file: string, seconds: number): Promise<string[]> {
  const out = await ffmpegReport(["-i", file, "-vf", "blackdetect=d=0.2:pix_th=0.06,freezedetect=n=0.001:d=1.2", "-an", "-f", "null", "-"]);
  const notes: string[] = [];
  const black = [...out.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  const lead = black.find(([a]) => a < 0.1);
  if (lead && lead[1] > 0.5) notes.push(`✗ The video starts with ${lead[1].toFixed(1)}s of black/blank screen.`);
  for (const [a, b] of black) if (!(lead && a === lead[0]) && b - a >= 0.4) notes.push(`✗ Black/blank screen from ${a.toFixed(1)}s to ${b.toFixed(1)}s.`);
  const frozen = [...out.matchAll(/freeze_start:\s*([\d.]+)[\s\S]*?freeze_duration:\s*([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  for (const [a, d] of frozen) {
    if (d >= seconds * 0.9) notes.push("✗ Nothing moves in the whole video: the scene isn't animating (is time driving it — kit.run / window.__seek / CSS keyframes?).");
    else if (d >= 2.5) notes.push(`⚠ Nothing moves from ${a.toFixed(1)}s for ${d.toFixed(1)}s — fine for a deliberate hold, dull otherwise: add slow background motion.`);
  }
  return notes;
}

/** One picture with 12 frames from across the video (4×3), for Kojy to look at. */
async function contactSheet(file: string, seconds: number, out: string): Promise<boolean> {
  try {
    await ffmpeg(["-i", file, "-vf", `fps=12/${Math.max(0.5, seconds).toFixed(3)},scale=480:-2,tile=4x3:padding=6:color=#222222`, "-frames:v", "1", "-q:v", "3", out], { timeoutMs: 60_000 });
    return existsSync(out);
  } catch { return false; }
}

export async function runVideoTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult | null> {
  const uuid = ctx.project.uuid;
  const root = projectDir(uuid);
  if (name === "video_kit") {
    mkdirSync(path.join(root, "video"), { recursive: true });
    let kit: string, scene0: string, anime: string;
    try { kit = kitJs(); scene0 = sceneHtml(); anime = animeBundle(); }
    catch (err) { return { ok: false, output: (err as Error).message, summary: "Video kit missing" }; }
    writeFileSync(path.join(root, "video/kit.js"), kit);
    writeFileSync(path.join(root, "video/anime.min.js"), anime);
    const scene = path.join(root, "video/scene.html");
    const wrote = args.reset === true || !existsSync(scene);
    if (wrote) writeFileSync(scene, scene0);
    ctx.changedFiles.add("video/kit.js"); ctx.changedFiles.add("video/anime.min.js"); if (wrote) ctx.changedFiles.add("video/scene.html");
    return {
      ok: true,
      output: `Wrote video/kit.js and video/anime.min.js (anime.js 4)${wrote ? " and a starter video/scene.html: a working 8-second, 3-shot film (parallax, whip and flash transitions, a flag that bends in the wind, petals, speed lines, shake, an end card). Change it, don't start from nothing." : " (video/scene.html already exists; reset=true replaces it with the starter)"}.
Kit (window.kit, seconds): film({duration, setup(stage,kit), build(tl,kit), frame(t,kit)}) — tl is a paused anime.js timeline (positions in ms: kit.ms(2.5)); anime.js is global \`anime\` (stagger, svg.morphTo, svg.createDrawable, createMotionPath, splitText).
Shots: shots([{el,start,in:'cut'|'fade'|'dip'|'flash'|'whip'|'zoom'|'wipe',d}]) · flash(at,{color}) · shake(el,{from,to,amp}).
Camera: parallax([{el,depth}],{from,to,x:[a,b],y:[a,b],zoom:[a,b]}) · camera(el,t,t0,t1,from,to).
Life: ribbon(pathEl,{x,y,length,width,angle,wind}) bending cloth/hair/flags · sway(els,{amp,speed}) · particles(box,{kind:'petals'|'snow'|'sparks'|'embers'|'dust'|'rain'|'bubbles'|'stars',count,wind,from,to}) · speedLines(box,{from,to}) · glow(els).
Text: split(el,'chars'|'words') + reveal(pieces,t,start) or tl.add(pieces,{…,delay:anime.stagger(80)}) · show · count · type. Maths: at(t,t0,t1,ease) · ramp(t,t0,t1,a,b) · noise(x,seed) · rand(i,seed) · lerp/clamp/map · every(fn(t)) for your own per-frame effect.
${VIDEO_RULES}
Next: storyboard, write the shots into video/scene.html, check moments with video_frames, then render_video preview=true.`,
      summary: "Video toolkit ready",
    };
  }
  if (name === "video_frames") return videoFrames(args, root);
  if (name !== "render_video") return null;

  const sceneRel = (() => { try { return cleanRelPath(s(args.scene).trim() || "video/scene.html"); } catch { return ""; } })();
  if (!sceneRel || !existsSync(path.join(root, sceneRel))) return { ok: false, output: `${sceneRel || "The scene"} doesn't exist. Run video_kit to get video/kit.js and a starter scene, then edit it.`, summary: "No scene to render" };
  const show = args.show_owner !== false;
  let audioRel = "";
  if (s(args.audio).trim()) {
    try { audioRel = cleanRelPath(s(args.audio).trim()); } catch { return { ok: false, output: "audio must be a file inside the project.", summary: "Bad audio path" }; }
    if (!existsSync(path.join(root, audioRel))) return { ok: false, output: `${audioRel} doesn't exist.`, summary: "Audio not found" };
  }
  const started = Date.now();
  try {
    return await withBrowser(root, async (session) => {
      const origin = await session.staticOrigin();
      const context = await session.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, reducedMotion: "no-preference" });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
      page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
      // The size is decided before the page loads (layouts use vw/vh).
      const probe = planRender({ ...(typeof args.width === "number" ? { width: args.width } : {}), ...(typeof args.height === "number" ? { height: args.height } : {}), fps: Number(args.fps) || 30, seconds: 1, preview: args.preview === true });
      if ("error" in probe) return { ok: false, output: probe.error, summary: "Bad video size" } satisfies ToolResult;
      await page.setViewportSize({ width: probe.width, height: probe.height });
      await page.goto(`${origin}/${sceneRel.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "load", timeout: 30_000 });
      await page.evaluate("document.fonts && document.fonts.ready").catch(() => undefined);
      await page.evaluate("window.__ready || null").catch(() => undefined);
      const sceneSeconds = await page.evaluate("window.__duration").then((d) => (typeof d === "number" ? d : undefined)).catch(() => undefined);
      const plan = planRender({ ...(typeof args.width === "number" ? { width: args.width } : {}), ...(typeof args.height === "number" ? { height: args.height } : {}), fps: Number(args.fps) || 30, ...(typeof args.seconds === "number" ? { seconds: args.seconds } : {}), ...(sceneSeconds ? { sceneSeconds } : {}), blur: args.motion_blur === true, preview: args.preview === true });
      if ("error" in plan) return { ok: false, output: plan.error, summary: "Bad video size" } satisfies ToolResult;
      const hasSeek = await page.evaluate("typeof window.__seek === 'function'").catch(() => false);
      const hasAnim = await page.evaluate("document.getAnimations().length > 0").catch(() => false);
      if (!hasSeek && !hasAnim) return { ok: false, output: `${sceneRel} has nothing driven by time: no window.__seek (use kit.run from video/kit.js) and no CSS animation. Rendering it would give a still picture.${errors.length ? ` Page errors: ${errors.slice(0, 3).join(" | ")}` : ""}`, summary: "Scene has no animation" } satisfies ToolResult;

      const outName = mediaName(s(args.name) || "video", "mp4");
      const outRel = `${MEDIA_DIR}/${outName}`;
      const outAbs = path.join(root, outRel);
      mkdirSync(path.dirname(outAbs), { recursive: true });
      const rate = plan.fps * plan.sub;
      const vf = [
        ...(plan.sub > 1 ? [`tmix=frames=${plan.sub}`, `select='not(mod(n\\,${plan.sub}))'`, `setpts=N/(${plan.fps}*TB)`] : []),
        "scale=out_color_matrix=bt709:out_range=tv", "format=yuv420p",
      ].join(",");
      const fade = Math.min(1.2, plan.seconds / 6);
      const ff = ["-f", "image2pipe", "-framerate", String(rate), "-c:v", "mjpeg", "-i", "pipe:0",
        ...(audioRel ? ["-i", path.join(root, audioRel)] : []),
        "-vf", vf, ...(plan.sub > 1 ? ["-r", String(plan.fps)] : []),
        "-c:v", "libx264", "-preset", args.preview === true ? "veryfast" : "slow", "-crf", args.preview === true ? "24" : "16", "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
        ...(audioRel ? ["-af", `afade=t=in:d=${fade.toFixed(2)},afade=t=out:st=${Math.max(0, plan.seconds - fade).toFixed(2)}:d=${fade.toFixed(2)}`, "-c:a", "aac", "-b:a", "192k", "-t", plan.seconds.toFixed(3)] : ["-an"]),
        "-movflags", "+faststart", outAbs];
      await ffmpeg(ff, { input: frames(page, plan), timeoutMs: 10 * 60_000 });
      await context.close();

      const bytes = statSync(outAbs).size;
      const notes = await checkVideo(outAbs, plan.seconds);
      if (errors.length) notes.push(`⚠ The scene page logged errors: ${[...new Set(errors)].slice(0, 3).join(" | ")}`);
      const sheetName = mediaName("sheet", "jpg");
      const sheetOk = await contactSheet(outAbs, plan.seconds, path.join(root, MEDIA_DIR, sheetName));
      const media: MediaItem[] = [{ path: outRel, kind: "video", name: outName, bytes, show, width: plan.width, height: plan.height, seconds: plan.seconds, caption: `${plan.width}×${plan.height} · ${plan.fps} fps · ${plan.seconds}s` }];
      if (sheetOk) media.push({ path: `${MEDIA_DIR}/${sheetName}`, kind: "image", name: sheetName, bytes: statSync(path.join(root, MEDIA_DIR, sheetName)).size, show: false, look: `${MEDIA_DIR}/${sheetName}`, caption: "contact sheet" });
      return {
        ok: !notes.some((n) => n.startsWith("✗")),
        output: `Rendered ${outRel}: ${plan.width}×${plan.height}, ${plan.fps} fps${plan.sub > 1 ? " with motion blur" : ""}, ${plan.seconds}s, ${(bytes / 1048576).toFixed(1)} MB, in ${Math.round((Date.now() - started) / 1000)}s${audioRel ? `, with ${audioRel}` : ""}.\n${notes.length ? notes.join("\n") : "✓ Automatic checks: no black frames, nothing frozen."}\n${sheetOk ? "The contact sheet (12 frames across the video, left→right, top→bottom) follows: LOOK at it — is the text readable and inside the frame, is each beat composed, any empty or cluttered frame? Fix and re-render if not." : ""}\n${show ? (args.preview === true ? "The draft was posted in the chat." : "The video was posted in the chat for the owner.") : "Not posted to the chat."}`,
        summary: `${args.preview === true ? "Draft video" : "Video"} rendered (${plan.seconds}s, ${plan.width}×${plan.height})`,
        media,
      } satisfies ToolResult;
    }, 12 * 60_000);
  } catch (err) {
    if (err instanceof BrowserUnavailable) return { ok: false, output: err.message, summary: "Browser not available right now" };
    return { ok: false, output: `The render failed: ${(err as Error).message}`, summary: "Video render failed" };
  }
}


/** The moments to look at: the given times (sorted, within the scene) or `count` spread evenly. */
export function frameTimes(times: unknown, count: unknown, duration: number): number[] {
  const d = Math.max(0.1, duration);
  const given = Array.isArray(times) ? times.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [];
  if (given.length) return [...new Set(given.map((x) => Math.min(d, Math.max(0, Math.round(x * 1000) / 1000))))].sort((a, b) => a - b).slice(0, 12);
  const n = Math.min(12, Math.max(1, typeof count === "number" ? Math.round(count) : 8));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * d / n) * 1000) / 1000);
}

async function videoFrames(args: Args, root: string): Promise<ToolResult> {
  const sceneRel = (() => { try { return cleanRelPath(s(args.scene).trim() || "video/scene.html"); } catch { return ""; } })();
  if (!sceneRel || !existsSync(path.join(root, sceneRel))) return { ok: false, output: `${sceneRel || "The scene"} doesn't exist. Run video_kit first.`, summary: "No scene to look at" };
  const size = planRender({ ...(typeof args.width === "number" ? { width: args.width } : {}), ...(typeof args.height === "number" ? { height: args.height } : {}), seconds: 1 });
  if ("error" in size) return { ok: false, output: size.error, summary: "Bad size" };
  const tmp = mkdtempSync(path.join(os.tmpdir(), "kojy-frames-"));
  try {
    return await withBrowser(root, async (session) => {
      const origin = await session.staticOrigin();
      const context = await session.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
      page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
      await page.goto(`${origin}/${sceneRel.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "load", timeout: 30_000 });
      await page.evaluate("document.fonts && document.fonts.ready").catch(() => undefined);
      await page.evaluate("window.__ready || null").catch(() => undefined);
      const duration = await page.evaluate("window.__duration").then((d) => (typeof d === "number" ? d : 8)).catch(() => 8);
      const times = frameTimes(args.times, args.count, duration);
      for (const [i, t] of times.entries()) {
        await seek(page, t);
        await page.evaluate((label) => {
          const el = document.createElement("div"); el.id = "__kojy_label"; el.textContent = label;
          el.style.cssText = "position:fixed;left:12px;top:10px;z-index:2147483647;font:600 34px/1.2 system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.72);padding:4px 12px;border-radius:8px";
          document.documentElement.appendChild(el);
        }, `${t.toFixed(2)}s`);
        await page.screenshot({ path: path.join(tmp, `f${String(i).padStart(2, "0")}.jpg`), type: "jpeg", quality: 85 });
        await page.evaluate(() => document.getElementById("__kojy_label")?.remove());
      }
      await context.close();
      const cols = Math.min(4, times.length), rows = Math.ceil(times.length / cols);
      const outName = mediaName("frames", "jpg");
      const outAbs = path.join(root, MEDIA_DIR, outName);
      mkdirSync(path.dirname(outAbs), { recursive: true });
      await ffmpeg(["-framerate", "1", "-i", path.join(tmp, "f%02d.jpg"), "-vf", `scale=480:-2,tile=${cols}x${rows}:padding=6:color=#222222`, "-frames:v", "1", "-q:v", "3", outAbs], { timeoutMs: 60_000 });
      const media: MediaItem[] = [{ path: `${MEDIA_DIR}/${outName}`, kind: "image", name: outName, bytes: statSync(outAbs).size, show: false, look: `${MEDIA_DIR}/${outName}`, caption: "scene frames" }];
      return {
        ok: true,
        output: `${times.length} frames of ${sceneRel} at ${times.map((t) => `${t}s`).join(", ")} (left→right, top→bottom, time in the corner) follow: LOOK at them. Is each shot composed and readable, do transitions look right mid-way, is anything a blob, empty, off-frame or cluttered? Fix the scene, then look again or render_video preview=true.${errors.length ? `\n⚠ The scene page logged errors: ${[...new Set(errors)].slice(0, 3).join(" | ")}` : ""}`,
        summary: `Looked at ${times.length} frames`,
        media,
      } satisfies ToolResult;
    }, 3 * 60_000);
  } catch (err) {
    if (err instanceof BrowserUnavailable) return { ok: false, output: err.message, summary: "Browser not available right now" };
    return { ok: false, output: `Couldn't take the frames: ${(err as Error).message}`, summary: "Frames failed" };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
