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

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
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

/** The toolkit written to video/kit.js. Plain browser JS, no dependencies. */
export const KIT_JS = `/* KojyAI video kit — a timeline you can seek: kit.run({duration, setup(stage), update(t, kit)}).
   Rendering sets the time for every frame (window.__seek), so motion is exact. Never use setTimeout/rAF/Date.now for animation. */
(() => {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, p) => a + (b - a) * p;
  const map = (t, t0, t1) => clamp((t - t0) / (t1 - t0));
  const ease = {
    linear: (p) => p,
    inOut: (p) => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    out: (p) => 1 - Math.pow(1 - p, 3),
    outQuart: (p) => 1 - Math.pow(1 - p, 4),
    outExpo: (p) => (p === 1 ? 1 : 1 - Math.pow(2, -10 * p)),
    in: (p) => p * p * p,
    back: (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); },
    spring: (p) => (p === 0 || p === 1 ? p : 1 - Math.pow(2, -9 * p) * Math.cos(p * 10 * Math.PI / 3 * 1.2) * 1),
  };
  /** Progress 0..1 of t between t0 and t1, eased. */
  const at = (t, t0, t1, e = 'out') => (typeof e === 'function' ? e : ease[e] || ease.out)(map(t, t0, t1));

  /** Splits an element's text into <span class="c"> per char (or word) and returns them. */
  function split(el, by = 'chars') {
    const text = el.textContent; el.textContent = '';
    const parts = by === 'words' ? text.split(/(\\s+)/) : [...text];
    return parts.map((p) => {
      if (/^\\s+$/.test(p)) { el.appendChild(document.createTextNode(' ')); return null; }
      const sp = document.createElement('span'); sp.className = 'c'; sp.textContent = p; sp.style.display = 'inline-block'; el.appendChild(sp); return sp;
    }).filter(Boolean);
  }
  /** Staggered reveal of split pieces: each rises, un-blurs and fades in. start/step in seconds. */
  function reveal(pieces, t, start, { step = 0.04, dur = 0.7, rise = 0.5, blur = 8, e = 'outExpo' } = {}) {
    pieces.forEach((el, i) => {
      const p = at(t, start + i * step, start + i * step + dur, e);
      el.style.opacity = p; el.style.transform = 'translateY(' + (1 - p) * rise + 'em)'; el.style.filter = blur ? 'blur(' + (1 - p) * blur + 'px)' : 'none';
    });
  }
  /** Fade/slide one element in between t0 and t1 and (optionally) out between o0 and o1. */
  function show(el, t, t0, t1, o0, o1, { y = 24, scale = 1 } = {}) {
    const pin = at(t, t0, t1, 'outExpo'); const pout = o0 == null ? 0 : at(t, o0, o1, 'in');
    const p = pin * (1 - pout);
    el.style.opacity = p; el.style.transform = 'translateY(' + ((1 - pin) * y - pout * y * .5) + 'px) scale(' + lerp(scale, 1, pin) + ')';
    el.style.visibility = p <= 0.001 ? 'hidden' : 'visible';
  }
  /** Slow camera move on the stage: from/to = {x, y, scale, rotate}. */
  function camera(stage, t, t0, t1, from, to, e = 'inOut') {
    const p = at(t, t0, t1, e); const v = (k, d) => lerp((from[k] ?? d), (to[k] ?? d), p);
    stage.style.transform = 'translate(' + v('x', 0) + 'px,' + v('y', 0) + 'px) scale(' + v('scale', 1) + ') rotate(' + v('rotate', 0) + 'deg)';
  }
  /** Number that counts up with an ease; returns the text. */
  const count = (t, t0, t1, from, to, { decimals = 0, prefix = '', suffix = '' } = {}) => prefix + lerp(from, to, at(t, t0, t1, 'outQuart')).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
  /** Typewriter: the first part of text that is typed by time t. */
  const type = (text, t, t0, cps = 22) => text.slice(0, Math.max(0, Math.floor((t - t0) * cps)));
  /** A deterministic pseudo-random 0..1 for index i (same every render). */
  const rand = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

  function run({ duration, setup, update }) {
    const kit = { clamp, lerp, map, ease, at, split, reveal, show, camera, count, type, rand, W: innerWidth, H: innerHeight, duration };
    const stage = document.getElementById('stage') || document.body;
    const ready = (async () => { if (document.fonts) await document.fonts.ready; if (setup) await setup(stage, kit); })();
    window.__duration = duration;
    window.__ready = ready;
    window.__seek = async (t) => { await ready; update(t, kit, stage); };
    ready.then(() => update(0, kit, stage));
  }
  window.kit = { run, clamp, lerp, map, ease, at, split, reveal, show, camera, count, type, rand };
})();
`;

export const SCENE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scene</title>
<!-- Fonts: load real ones (design_direction gives a pair). They are awaited before frame 1. -->
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600..800&family=Inter:wght@400;500;600&display=swap">
<style>
  :root { --bg:#0b0b14; --ink:#f5f3ff; --muted:#a8a4c8; --accent:#7c5cff; --accent2:#ff5ca8; }
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 100vw; height: 100vh; overflow: hidden; background: var(--bg); color: var(--ink); font-family: Inter, system-ui, sans-serif; }
  #stage { position: absolute; inset: 0; transform-origin: 50% 50%; }
  .bg { position: absolute; inset: -20%; background: radial-gradient(40% 40% at 30% 30%, color-mix(in oklab, var(--accent) 55%, transparent), transparent 70%), radial-gradient(35% 35% at 75% 70%, color-mix(in oklab, var(--accent2) 45%, transparent), transparent 70%); filter: blur(40px); }
  .grain { position: absolute; inset: 0; opacity: .07; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence baseFrequency='.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23n)'/%3E%3C/svg%3E"); }
  .scene { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; padding: 0 8vw; gap: 2.2vh; }
  h1 { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: clamp(48px, 9vw, 150px); line-height: 1; letter-spacing: -.03em; }
  p.sub { font-size: clamp(22px, 2.4vw, 42px); color: var(--muted); max-width: 22em; margin-inline: auto; }
  .bar { height: 6px; width: min(40vw, 640px); margin: 3vh auto 0; background: color-mix(in oklab, var(--ink) 15%, transparent); border-radius: 9px; overflow: hidden; }
  .bar i { display: block; height: 100%; width: 100%; background: linear-gradient(90deg, var(--accent), var(--accent2)); transform-origin: left; }
</style></head>
<body>
<div id="stage">
  <div class="bg" id="bg"></div>
  <div class="scene" id="s1"><h1 id="title">Your big idea, in a few words</h1><p class="sub" id="sub">One short line that says why it matters.</p><div class="bar"><i id="fill"></i></div></div>
  <div class="grain"></div>
</div>
<script src="kit.js"></script>
<script>
  // Time is the ONLY input: update(t) draws the exact frame for second t. Put every scene's timing here.
  let pieces;
  kit.run({
    duration: 6,
    setup() { pieces = kit.split(document.getElementById('title'), 'words'); },
    update(t, k, stage) {
      k.camera(stage, t, 0, 6, { scale: 1.0 }, { scale: 1.06 });                       // slow push-in all the time
      document.getElementById('bg').style.transform = 'translate(' + Math.sin(t * .5) * 3 + '%,' + Math.cos(t * .4) * 3 + '%)';
      k.reveal(pieces, t, 0.3, { step: 0.12, dur: 0.9, rise: .6 });                      // title words rise in
      k.show(document.getElementById('sub'), t, 1.4, 2.2, 5.2, 5.8);                     // subtitle in, out at the end
      document.getElementById('fill').style.transform = 'scaleX(' + k.at(t, 1.6, 4.8, 'inOut') + ')';
      document.getElementById('s1').style.opacity = 1 - k.at(t, 5.4, 6, 'in');
    },
  });
</script>
</body></html>
`;

export const VIDEO_RULES = `MAKING THE VIDEO LOOK DESIGNED (follow these):
- Storyboard first (propose_plan): 3-6 beats, each ONE idea, 2-4 s; total 10-30 s unless asked. Write the on-screen words: ≤ 7 words per beat, big (text height ≥ 6% of the frame), inside 6% safe margins.
- Palette + 1-2 real fonts from design_direction; consistent across beats. Real imagery: image_search + download_image into video/ (never hot-linked), shown with slow zoom (Ken Burns, scale 1→1.08).
- Motion: never linear — kit.at(t,t0,t1,'outExpo'|'inOut'|'back'). Stagger (40-120 ms between items). Overlap transitions 300-500 ms (next beat starts while the last fades). Always something subtly moving in the background (slow gradient drift, parallax, particles with kit.rand).
- Rhythm: fast in (0.5-0.8 s), hold long enough to read (≥ 0.35 s per word), fast out. Final beat holds ≥ 1 s on a clean end card. No dead frame at the start or end.
- Only drive things from the time t. No setTimeout, requestAnimationFrame, Date.now or CSS transitions; CSS @keyframes are fine (they are set to the same t).
- Check: render_video preview=true first (fast draft), look at the contact sheet and the checks, fix, then the final render. Compare against the storyboard: is every beat readable, centred, not cramped, not empty?`;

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

/** One picture with frames from across the video (3×2), for Kojy to look at. */
async function contactSheet(file: string, seconds: number, out: string): Promise<boolean> {
  try {
    await ffmpeg(["-i", file, "-vf", `fps=6/${Math.max(0.5, seconds).toFixed(3)},scale=640:-2,tile=3x2:padding=6:color=#222222`, "-frames:v", "1", "-q:v", "3", out], { timeoutMs: 60_000 });
    return existsSync(out);
  } catch { return false; }
}

export async function runVideoTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult | null> {
  const uuid = ctx.project.uuid;
  const root = projectDir(uuid);
  if (name === "video_kit") {
    mkdirSync(path.join(root, "video"), { recursive: true });
    writeFileSync(path.join(root, "video/kit.js"), KIT_JS);
    const scene = path.join(root, "video/scene.html");
    const wrote = args.reset === true || !existsSync(scene);
    if (wrote) writeFileSync(scene, SCENE_HTML);
    ctx.changedFiles.add("video/kit.js"); if (wrote) ctx.changedFiles.add("video/scene.html");
    return {
      ok: true,
      output: `Wrote video/kit.js${wrote ? " and a starter video/scene.html (a working 6-second title scene: change it, don't start from nothing)" : " (video/scene.html already exists; reset=true replaces it)"}.\nKit API (window.kit): run({duration, setup(stage,kit), update(t,kit,stage)}) · at(t,t0,t1,ease) eased 0..1 · ease: linear/out/outQuart/outExpo/in/inOut/back/spring · split(el,'chars'|'words') + reveal(pieces,t,start,{step,dur,rise,blur}) · show(el,t,in0,in1,out0,out1) · camera(stage,t,t0,t1,{scale,x,y,rotate},{…}) · count(t,t0,t1,from,to,{prefix,suffix}) · type(text,t,t0,cps) · rand(i) · lerp/clamp/map.\n${VIDEO_RULES}\nNext: write the beats into video/scene.html's update(t), then render_video preview=true.`,
      summary: "Video toolkit ready",
    };
  }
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
        output: `Rendered ${outRel}: ${plan.width}×${plan.height}, ${plan.fps} fps${plan.sub > 1 ? " with motion blur" : ""}, ${plan.seconds}s, ${(bytes / 1048576).toFixed(1)} MB, in ${Math.round((Date.now() - started) / 1000)}s${audioRel ? `, with ${audioRel}` : ""}.\n${notes.length ? notes.join("\n") : "✓ Automatic checks: no black frames, nothing frozen."}\n${sheetOk ? "The contact sheet (6 frames across the video, left→right, top→bottom) follows: LOOK at it — is the text readable and inside the frame, is each beat composed, any empty or cluttered frame? Fix and re-render if not." : ""}\n${show ? (args.preview === true ? "The draft was posted in the chat." : "The video was posted in the chat for the owner.") : "Not posted to the chat."}`,
        summary: `${args.preview === true ? "Draft video" : "Video"} rendered (${plan.seconds}s, ${plan.width}×${plan.height})`,
        media,
      } satisfies ToolResult;
    }, 12 * 60_000);
  } catch (err) {
    if (err instanceof BrowserUnavailable) return { ok: false, output: err.message, summary: "Browser not available right now" };
    return { ok: false, output: `The render failed: ${(err as Error).message}`, summary: "Video render failed" };
  }
}

