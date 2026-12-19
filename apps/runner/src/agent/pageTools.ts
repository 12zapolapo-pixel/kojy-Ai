/**
 * screenshot and record_page: Kojy opens the owner's page (or a public one for
 * reference) in a real browser, looks at it, checks it, and — when the owner
 * asks — sends the picture or a short video of it to the chat.
 * OWNERSHIP: apps/runner/src/agent
 *
 * Where a page comes from (never anywhere else; see browser.ts):
 *   file   a file of the project, served from its folder (static sites)
 *   route  a page of the bot's own web server (PORT), when it is running
 *   url    a public web page
 */

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { botSiteDomain, botWebPort, cleanRelPath, projectDir } from "@kojyai/shared/projects";
import type { ToolSpec } from "./groq.js";
import type { ToolContext, ToolResult } from "./tools.js";
import { BrowserUnavailable, withBrowser, type BrowserSession } from "./browser.js";
import { MEDIA_DIR, ffmpeg, imageInfo, makeLookCopy, mediaName, saveMedia, type MediaItem } from "./media.js";
import { urlProblem } from "./webFetch.js";

type Args = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const str = (description: string) => ({ type: "string", description });

const ACTIONS = {
  type: "array", description: "Things to do before the picture (up to 12), e.g. [{click:'#menu'},{scroll:600},{wait:500},{type:'#email',text:'a@b.co'},{hover:'.card'}]",
  items: { type: "object", properties: { click: str("CSS selector or visible text"), hover: str("CSS selector"), type: str("CSS selector of an input"), text: str("text to type (with type)"), press: str("a key, e.g. Enter"), scroll: { type: "number", description: "pixels down (negative: up)" }, scroll_to: str("CSS selector to scroll into view"), wait: { type: "number", description: "milliseconds (max 3000)" } } },
};
const WHERE = {
  file: str("a page of this project, e.g. index.html (static sites; default index.html when nothing else is given)"),
  route: str("a page of the bot's own web server, e.g. /about (the bot must be running and listening on PORT)"),
  url: str("a public web page (to study a reference design)"),
};

export const PAGE_TOOL_SPECS: ToolSpec[] = [
  {
    type: "function", function: {
      name: "screenshot",
      description: "Open a page in a real browser and take a screenshot — and check it: broken images, text too small or low-contrast, sideways scrolling, console errors, fonts used. You get to see the picture. show_owner=true (default) also posts it in the chat: use it whenever the owner asks to see their site/page. ALWAYS screenshot your own web designs (desktop and mobile) and fix what looks off before saying they're done.",
      parameters: {
        type: "object", properties: {
          ...WHERE,
          device: { type: "string", enum: ["desktop", "mobile", "tablet", "both"], description: "default desktop; both = desktop and phone" },
          full_page: { type: "boolean", description: "the whole page, not just the first screen (default true)" },
          dark: { type: "boolean", description: "prefers-color-scheme: dark" },
          wait_ms: { type: "number", description: "extra wait for animations (default 800, max 5000)" },
          actions: ACTIONS, selector: str("only this element"), show_owner: { type: "boolean", description: "post the picture in the chat (default true)" },
          look: { type: "boolean", description: "let you see it (default true; false when you only need the checks)" },
        },
      },
    },
  },
  {
    type: "function", function: {
      name: "record_page",
      description: "Record a short video of someone using the page: scrolling, clicking, typing (like a screen recording) — a website walk-through for the owner. Saved as an MP4 in kojy_media and posted in the chat. For made-up animated videos (intros, ads, explainers) use render_video instead.",
      parameters: {
        type: "object", properties: {
          ...WHERE, device: { type: "string", enum: ["desktop", "mobile"], description: "default desktop" },
          actions: ACTIONS, seconds: { type: "number", description: "total length at most (default 12, max 45); the page is recorded until the actions are done" },
          show_owner: { type: "boolean", description: "post it in the chat (default true)" },
        },
      },
    },
  },
];

const DEVICES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" },
} as const;
type Device = keyof typeof DEVICES;

/** The part after /b/ in the bot's real link: its custom name, else its id. */
const botWebKey = (ctx: ToolContext) => (ctx.project as { webName?: string | null }).webName || ctx.project.uuid;

/**
 * Requests that left the bot's web address (they started with "/", so at the
 * real link they reach KojyAI's website, not the bot): what to tell Kojy.
 */
export function outsideAddressNote(failed: string[], key: string): string | null {
  const outside = [...new Set(failed.map((f) => /^\S+ (\/\S*)/.exec(f)?.[1]?.split("?")[0]).filter((p): p is string => !!p && !p.startsWith(`/b/${key}/`) && p !== `/b/${key}`))];
  if (!outside.length) return null;
  return `✗ ${outside.slice(0, 4).join(", ")} ${outside.length === 1 ? "was" : "were"} asked for from the site's root, outside the bot's address /b/${key}/: at the owner's link that reaches KojyAI's website, not the bot, so it fails for them even though it works at the bare port. `
    + `Use relative paths in the page (fetch("api/x"), src="static/a.png", no leading "/"), or build absolute ones from the X-Forwarded-Prefix header / KOJY_WEB_URL. Don't tell the owner it works until this check is clean.`;
}

/** The address to open, and what's wrong with the choice (if anything). */
export async function resolveTarget(session: BrowserSession, ctx: ToolContext, args: Args): Promise<{ url: string; label: string } | { error: string }> {
  const url = s(args.url).trim();
  if (url) {
    const problem = urlProblem(url);
    return problem ? { error: problem } : { url, label: url.replace(/^https?:\/\//, "").slice(0, 60) };
  }
  const route = s(args.route).trim();
  if (route) {
    if (!route.startsWith("/")) return { error: "route starts with /, e.g. /about." };
    // Opened as at the owner's real link, not the bare port: its own address (no sandbox) when
    // the server gives bots one, else /b/<key>/… with the same sandbox and headers.
    const own = botSiteDomain() !== null;
    const origin = await session.botOrigin(botWebPort(ctx.project.id), own ? null : botWebKey(ctx));
    return { url: `${origin}${own ? "" : `/b/${botWebKey(ctx)}`}${route}`, label: `the bot's web page ${route}` };
  }
  let file = s(args.file).trim() || "index.html";
  try { file = cleanRelPath(file); } catch { return { error: "That file path isn't inside the project." }; }
  const abs = path.join(projectDir(ctx.project.uuid), file);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return { error: `${file} doesn't exist in the project. Write the page first (an index.html), or pass route for the bot's own web server, or url for a public page.` };
  }
  const origin = await session.staticOrigin();
  return { url: `${origin}/${file.split("/").map(encodeURIComponent).join("/")}`, label: file };
}

/** Runs in the page: what a designer would check by eye, as numbers. */
const INSPECT = `() => {
  const out = {};
  const vw = innerWidth;
  const de = document.documentElement;
  out.title = document.title; out.lang = de.lang || ''; out.viewport = !!document.querySelector('meta[name=viewport]');
  out.h1 = document.querySelectorAll('h1').length;
  out.overflowX = de.scrollWidth > vw + 2 ? de.scrollWidth : 0;
  out.height = Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0);
  out.images = [...document.images].map(i => ({ src: i.currentSrc || i.src, ok: i.complete && i.naturalWidth > 0, alt: i.hasAttribute('alt'), w: i.naturalWidth })).slice(0, 80);
  const bgOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const m = cs.backgroundColor.match(/rgba?\\(([^)]+)\\)/);
      if (m) { const p = m[1].split(',').map(Number); if (p.length < 4 || p[3] > 0.6) return p.slice(0, 3); }
    }
    return [255, 255, 255];
  };
  const lum = (c) => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const bad = []; let tiny = 0, small = 0, textEls = 0;
  const walker = document.createTreeWalker(document.body || de, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n && textEls < 600; n = walker.nextNode()) {
    const el = n.parentElement; const t = (n.textContent || '').trim();
    if (!el || !t || seen.has(el) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
    seen.add(el); textEls++;
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (cs.visibility === 'hidden' || cs.display === 'none' || r.width === 0 || r.height === 0 || +cs.opacity === 0) continue;
    const size = parseFloat(cs.fontSize); if (size < 12) tiny++;
    const fg = cs.color.match(/rgba?\\(([^)]+)\\)/); const bg = bgOf(el);
    if (!fg || !bg) continue;
    const fc = fg[1].split(',').map(Number); const a = fc.length > 3 ? fc[3] : 1; if (a < 0.9) continue;
    const l1 = lum(fc.slice(0, 3)), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) bad.push({ ratio: Math.round(ratio * 100) / 100, text: t.slice(0, 40), tag: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') });
  }
  bad.sort((a, b) => a.ratio - b.ratio); out.lowContrast = bad.length; out.worstContrast = bad.slice(0, 5); out.tinyText = tiny;
  for (const el of document.querySelectorAll('a, button, input, select, textarea, [role=button]')) { const r = el.getBoundingClientRect(); if (r.width && r.height && (r.width < 32 || r.height < 32)) small++; }
  out.smallTargets = small;
  const fam = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim() : null; };
  out.bodyFont = fam('body'); out.headingFont = fam('h1') || fam('h2');
  out.loadedFonts = [...new Set([...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/["']/g, '')))].slice(0, 8);
  out.noAlt = [...document.images].filter(i => !i.hasAttribute('alt')).length;
  out.sections = document.querySelectorAll('section, header, footer, main, article').length;
  out.media = [...document.querySelectorAll('video, audio')].slice(0, 10).map(m => ({ tag: m.tagName.toLowerCase(), src: (m.currentSrc || m.src || (m.querySelector('source') || {}).src || '').slice(0, 90), error: m.error ? m.error.code : 0, ready: m.readyState, net: m.networkState }));
  const shown = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0; };
  const errs = [];
  for (const el of document.querySelectorAll('body *')) {
    if (errs.length >= 4 || el.children.length > 2 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    const t = (el.textContent || '').trim().replace(/\\s+/g, ' ');
    if (t.length > 3 && t.length < 160 && /\\b(error|failed|failure|couldn['’]t|could not|can['’]t load|unable to|went wrong|not available|unavailable)\\b/i.test(t) && shown(el) && !errs.some(e => e.includes(t) || t.includes(e))) errs.push(t);
  }
  out.errorText = errs;
  return out;
}`;

interface Inspection {
  title: string; lang: string; viewport: boolean; h1: number; overflowX: number; height: number;
  images: { src: string; ok: boolean; alt: boolean; w: number }[]; lowContrast: number; worstContrast: { ratio: number; text: string; tag: string }[];
  tinyText: number; smallTargets: number; bodyFont: string | null; headingFont: string | null; loadedFonts: string[]; noAlt: number; sections: number;
  media?: { tag: string; src: string; error: number; ready: number; net: number }[]; errorText?: string[];
}

const GENERIC_FONTS = /^(serif|sans-serif|system-ui|ui-sans-serif|-apple-system|blinkmacsystemfont|times new roman|times|arial|helvetica|segoe ui|monospace|liberation serif|dejavu sans|roboto)$/i;

/** The checks as short lines for Kojy (problems first). */
export function describeInspection(i: Inspection, device: string, issues: { console: string[]; failed: string[] }): string {
  const lines: string[] = [];
  const broken = i.images.filter((x) => !x.ok);
  if (broken.length) lines.push(`✗ ${broken.length} of ${i.images.length} images did NOT load: ${broken.slice(0, 5).map((b) => b.src.slice(0, 90)).join(" · ")} — replace them (image_search, then download_image) and never hot-link a URL you haven't opened.`);
  if (i.overflowX) lines.push(`✗ The page scrolls sideways (content ${i.overflowX}px wide on a ${device} screen): something is wider than the screen.`);
  if (i.lowContrast) lines.push(`✗ ${i.lowContrast} text pieces are hard to read (contrast too low), worst: ${i.worstContrast.map((w) => `"${w.text}" ${w.ratio}:1 (${w.tag})`).join("; ")}.`);
  if (i.tinyText > 3) lines.push(`✗ ${i.tinyText} pieces of text are smaller than 12px.`);
  if (device === "mobile" && i.smallTargets > 3) lines.push(`⚠ ${i.smallTargets} buttons/links are smaller than 32px: hard to tap.`);
  if (!i.viewport) lines.push("✗ No <meta name=\"viewport\">: phones show a shrunken desktop page.");
  for (const m of mediaProblems(i.media ?? [])) lines.push(m);
  if (i.errorText?.length) lines.push(`✗ The page shows an error: ${i.errorText.map((t) => `"${t}"`).join(" · ")} — the owner sees this.`);
  if (issues.console.length) lines.push(`✗ Console errors: ${issues.console.slice(0, 4).join(" | ")}`);
  if (issues.failed.length) lines.push(`✗ Requests that failed: ${issues.failed.slice(0, 5).join(" | ")}`);
  if (i.bodyFont && GENERIC_FONTS.test(i.bodyFont) && !i.loadedFonts.length) lines.push(`⚠ The text uses the browser's default font (${i.bodyFont}) — it will look plain. Pick real fonts (design_direction suggests pairs).`);
  if (i.h1 !== 1) lines.push(`⚠ ${i.h1} <h1> headings (should be exactly 1).`);
  if (i.noAlt) lines.push(`⚠ ${i.noAlt} images have no alt text.`);
  const facts = `Title "${i.title || "(none)"}" · ${i.height}px tall · ${i.sections} sections · fonts: ${[i.headingFont, i.bodyFont].filter(Boolean).join(" / ") || "?"}${i.loadedFonts.length ? ` (loaded: ${i.loadedFonts.join(", ")})` : ""} · ${i.images.length} images`;
  return `${lines.length ? lines.join("\n") : "✓ No problems found by the automatic checks (still look at the picture: layout, spacing and style are yours to judge)."}\n${facts}`;
}

const MEDIA_ERRORS: Record<number, string> = { 1: "loading was stopped", 2: "a network error", 3: "it couldn't be decoded", 4: "the source can't be played (blocked, missing or an unsupported format)" };

/** Video and audio players that failed, or have nothing to play. */
export function mediaProblems(media: { tag: string; src: string; error: number; ready: number; net: number }[]): string[] {
  const out: string[] = [];
  for (const m of media) {
    const what = `A <${m.tag}>${m.src ? ` (${m.src})` : ""}`;
    if (m.error) out.push(`✗ ${what} failed to load: ${MEDIA_ERRORS[m.error] ?? `error ${m.error}`}. It won't play for the owner.`);
    else if (m.net === 3) out.push(`✗ ${what} has no playable source. It won't play for the owner.`);
    else if (m.src && m.ready === 0) out.push(`⚠ ${what} hasn't loaded any data yet: check it plays (wait_ms, or a click on play) before saying it works.`);
  }
  return out.slice(0, 4);
}

/** What Kojy must do before calling a page fixed (in the tool's answer: the instructions have no room). */
export const FIX_CHECK_NOTE = "When the owner reported a problem on this page, this check must repeat what they did (actions: click the video, button or link they used) and come back without that ✗ before you say it's fixed. A fallback, sample, placeholder or \"simulated\" result is not a fix: if the real thing still fails, tell the owner what fails and why.";

async function runActions(page: Page, actions: unknown): Promise<string[]> {
  const notes: string[] = [];
  if (!Array.isArray(actions)) return notes;
  for (const a of actions.slice(0, 12) as Record<string, unknown>[]) {
    try {
      if (typeof a.click === "string") {
        const sel = a.click;
        await (/^[.#[]|^[a-z]+[.#[:>\s]/i.test(sel) && !sel.includes(" ") ? page.locator(sel).first() : page.getByText(sel, { exact: false }).first()).click({ timeout: 4000 });
      }
      if (typeof a.hover === "string") await page.locator(a.hover).first().hover({ timeout: 4000 });
      if (typeof a.type === "string") await page.locator(a.type).first().fill(s(a.text), { timeout: 4000 });
      if (typeof a.press === "string") await page.keyboard.press(a.press);
      if (typeof a.scroll === "number") await page.mouse.wheel(0, a.scroll);
      if (typeof a.scroll_to === "string") await page.locator(a.scroll_to).first().scrollIntoViewIfNeeded({ timeout: 4000 });
      if (typeof a.wait === "number") await page.waitForTimeout(Math.min(3000, Math.max(0, a.wait)));
      else await page.waitForTimeout(250);
    } catch (e) { notes.push(`Action ${JSON.stringify(a).slice(0, 80)} failed: ${(e as Error).message.split("\n")[0]?.slice(0, 100)}`); }
  }
  return notes;
}

/** Scrolls the whole page once so lazy images and scroll animations have started. */
async function warmUp(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const h = Math.min(document.documentElement.scrollHeight, 14000);
    for (let y = 0; y < h; y += Math.max(300, innerHeight * 0.7)) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
    scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 200));
  }).catch(() => undefined);
}

export async function runPageTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult | null> {
  if (name !== "screenshot" && name !== "record_page") return null;
  const uuid = ctx.project.uuid;
  const show = args.show_owner !== false;
  try {
    return await withBrowser(projectDir(uuid), async (session) => {
      const target = await resolveTarget(session, ctx, args);
      if ("error" in target) return { ok: false, output: target.error, summary: "Couldn't open the page" } satisfies ToolResult;

      if (name === "record_page") return recordPage(session, ctx, args, target, show);

      const wanted: Device[] = args.device === "both" ? ["desktop", "mobile"] : [(["desktop", "mobile", "tablet"].includes(s(args.device)) ? s(args.device) : "desktop") as Device];
      const media: MediaItem[] = [];
      const reports: string[] = [];
      const images: string[] = [];
      for (const device of wanted) {
        const context = await session.newContext({ ...DEVICES[device], colorScheme: args.dark === true ? "dark" : "light", locale: "en-US" });
        const page = await context.newPage();
        const consoleErrors: string[] = [], failed: string[] = [];
        page.on("pageerror", (e) => consoleErrors.push(e.message.slice(0, 160)));
        page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)); });
        page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url().replace(/^https?:\/\/(127\.0\.0\.1:\d+)?/, "").slice(0, 90)}`); });
        page.on("requestfailed", (r) => failed.push(`${r.failure()?.errorText ?? "failed"} ${r.url().replace(/^https?:\/\/127\.0\.0\.1:\d+/, "").slice(0, 90)}`));
        const response = await page.goto(target.url, { waitUntil: "load", timeout: 25_000 }).catch((e: Error) => { throw new Error(`The page didn't open (${e.message.split("\n")[0]}). ${args.route ? "Is the bot running and listening on PORT?" : ""}`); });
        if (response && response.status() >= 400) { reports.push(`⚠ ${device}: the page answered HTTP ${response.status()}.`); }
        await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => undefined);
        await page.evaluate("document.fonts && document.fonts.ready").catch(() => undefined);
        if (args.full_page !== false) await warmUp(page);
        const actionNotes = await runActions(page, args.actions);
        await page.waitForTimeout(Math.min(5000, Math.max(0, typeof args.wait_ms === "number" ? args.wait_ms : 800)));
        const inspection = await page.evaluate(`(${INSPECT})()`).catch(() => null) as Inspection | null;

        const full = args.full_page !== false && !s(args.selector);
        let buf: Buffer;
        const selector = s(args.selector);
        if (selector) buf = await page.locator(selector).first().screenshot({ timeout: 8000 });
        else {
          const height = inspection?.height ?? 0;
          buf = await page.screenshot({ fullPage: full && height <= 12_000, type: "png", ...(full && height > 12_000 ? { clip: { x: 0, y: 0, width: DEVICES[device].viewport.width, height: 12_000 } } : {}) });
        }
        const info = imageInfo(buf);
        const file = saveMedia(uuid, mediaName(`shot-${device}`, "png"), buf);
        const look = args.look === false ? undefined : (await makeLookCopy(uuid, file)) ?? undefined;
        media.push({ path: file, kind: "image", name: path.basename(file), bytes: buf.length, show, ...(look ? { look } : {}), ...(info?.width ? { width: info.width, height: info.height } : {}), caption: `${device} · ${target.label}` });
        images.push(file);
        const outside = args.route && botSiteDomain() === null ? outsideAddressNote(failed, botWebKey(ctx)) : null;
        reports.push(`${device.toUpperCase()} (${info?.width}×${info?.height}) ${file}\n${inspection ? describeInspection(inspection, device, { console: consoleErrors, failed }) : "(the page checks could not run)"}${outside ? `\n${outside}` : ""}${actionNotes.length ? `\n${actionNotes.join("\n")}` : ""}`);
        await context.close();
      }
      const blocked = session.blocked.length ? `\n(The browser blocked: ${[...new Set(session.blocked)].slice(0, 4).join("; ")} — pages can only load public https/http resources.)` : "";
      return {
        ok: true,
        output: `Screenshot of ${target.label}:\n${reports.join("\n\n")}${blocked}\n${show ? "It was posted in the chat for the owner." : "It was not posted to the chat."}${args.route || args.file ? `\n${FIX_CHECK_NOTE}` : ""}`,
        summary: `Screenshot of ${target.label}${wanted.length > 1 ? " (desktop + phone)" : ""}`,
        media,
      } satisfies ToolResult;
    });
  } catch (err) {
    if (err instanceof BrowserUnavailable) return { ok: false, output: err.message, summary: "Browser not available right now" };
    return { ok: false, output: `The browser step failed: ${(err as Error).message}`, summary: "Screenshot failed" };
  }
}

async function recordPage(session: BrowserSession, ctx: ToolContext, args: Args, target: { url: string; label: string }, show: boolean): Promise<ToolResult> {
  const uuid = ctx.project.uuid;
  const device = args.device === "mobile" ? "mobile" : "desktop";
  const dev = DEVICES[device];
  const tmp = path.join(projectDir(uuid), MEDIA_DIR, `.rec-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(tmp, { recursive: true });
  const size = { width: dev.viewport.width, height: dev.viewport.height };
  try {
    const context = await session.newContext({ viewport: size, isMobile: dev.isMobile, hasTouch: dev.hasTouch, deviceScaleFactor: 1 });
    const page = await context.newPage();
    // Chrome's own screencast (frames with timestamps, sent when the picture changes): needs no extra video recorder.
    const cdp = await context.newCDPSession(page);
    const shots: { t: number; file: string }[] = [];
    cdp.on("Page.screencastFrame", (e: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      const file = path.join(tmp, `f${String(shots.length).padStart(5, "0")}.jpg`);
      writeFileSync(file, Buffer.from(e.data, "base64"));
      shots.push({ t: e.metadata.timestamp ?? Date.now() / 1000, file });
      void cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => undefined);
    });
    const limit = Math.min(45, Math.max(3, typeof args.seconds === "number" ? args.seconds : 12)) * 1000;
    const started = Date.now();
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: size.width, maxHeight: size.height, everyNthFrame: 1 });
    await page.goto(target.url, { waitUntil: "load", timeout: 25_000 }).catch((e: Error) => { throw new Error(`The page didn't open (${e.message.split("\n")[0]}).`); });
    await page.waitForTimeout(900);
    const actions = Array.isArray(args.actions) && args.actions.length ? args.actions : [{ scroll: 500, wait: 700 }, { scroll: 500, wait: 700 }, { scroll: 600, wait: 700 }, { scroll: -2000, wait: 600 }];
    const notes: string[] = [];
    for (const a of actions.slice(0, 12) as Record<string, unknown>[]) {
      if (Date.now() - started > limit) break;
      // Scrolling in small steps looks like a person; one big jump looks broken.
      const px = typeof a.scroll === "number" ? a.scroll : 0;
      const steps = px ? Math.min(24, Math.ceil(Math.abs(px) / 50)) : 1;
      if (px && steps > 1) {
        for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, px / steps); await page.waitForTimeout(30); }
        notes.push(...await runActions(page, [{ ...a, scroll: undefined }]));
      } else notes.push(...await runActions(page, [a]));
    }
    await page.waitForTimeout(700);
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    const seconds = Math.round((Date.now() - started) / 1000);
    await context.close();
    if (shots.length < 2) throw new Error("The browser produced no picture frames.");

    // Frames come when the page changes: hold each for as long as it was on screen, then encode at a steady 30 fps.
    const list = shots.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.01, Math.min(3, (shots[i + 1]?.t ?? f.t + 0.7) - f.t)).toFixed(3)}`).join("\n");
    writeFileSync(path.join(tmp, "list.txt"), `${list}\nfile '${shots[shots.length - 1]!.file}'\n`);
    const name = mediaName(`walkthrough-${device}`, "mp4");
    const out = path.join(projectDir(uuid), MEDIA_DIR, name);
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", path.join(tmp, "list.txt"), "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", "-an", out], { timeoutMs: 180_000 });
    const bytes = statSync(out).size;
    return {
      ok: true,
      output: `Recorded ${target.label} (${device}, ~${seconds}s): ${MEDIA_DIR}/${name} (${(bytes / 1048576).toFixed(1)} MB).${notes.length ? `\n${notes.join("\n")}` : ""}\n${show ? "It was posted in the chat for the owner." : ""}`,
      summary: `Recorded a video of ${target.label}`,
      media: [{ path: `${MEDIA_DIR}/${name}`, kind: "video", name, bytes, show, seconds, width: size.width, height: size.height, caption: `walk-through · ${target.label}` }],
    };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
