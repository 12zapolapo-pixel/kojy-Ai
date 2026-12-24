/**
 * A headless browser for Kojy: screenshots of the owner's pages, page checks,
 * video frames. OWNERSHIP: apps/runner/src/agent
 *
 * The runner sits on KojyAI's private network, so the browser is never given
 * a direct line out. Chromium is started with `--proxy-server` pointing at a
 * small proxy of our own (below) that
 *   - resolves every public host through the same "public addresses only"
 *     lookup fetch_url uses (checked when the connection is made, so no
 *     DNS-rebinding window),
 *   - allows only ports 80/443 on the public internet, and
 *   - lets the page reach 127.0.0.1 ONLY on the ports this session opened
 *     (the project's own static server, or the bot's web port) — never the
 *     runner's own services.
 * Loopback goes through the proxy too (`<-loopback>` in the bypass list).
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext } from "playwright-core";
import { BOT_PAGE_CORS, BOT_PAGE_HEADERS, BOT_SITE_HEADERS, DROP_FROM_BOT, botPreflight } from "@kojyai/shared/projects";
import { isPrivateAddress, publicOnly } from "./webFetch.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff",
  ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".map": "application/json", ".wasm": "application/wasm",
};

/** Serves a project's folder read-only on 127.0.0.1 (a random port) so a static site can be opened like a real one. */
export function startStaticServer(root: string): Promise<{ port: number; close: () => void }> {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith("/")) rel += "index.html";
      let file = path.resolve(base, `.${rel}`);
      if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403).end("Forbidden"); return; }
      if (!existsSync(file) && !path.extname(file) && existsSync(`${file}.html`)) file += ".html";
      if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }
      // A symlink out of the project is not followed.
      const real = realpathSync(file);
      if (real !== base && !real.startsWith(base + path.sep)) { res.writeHead(403).end("Forbidden"); return; }
      res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(readFileSync(file));
    } catch { res.writeHead(400).end("Bad request"); }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() }));
  });
}

/** Not passed either way: they describe one hop, not the request. (content-encoding does go along: the body is passed on as it came.) */
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authorization", "proxy-connection", "te", "trailer", "host", "content-length"]);

/** What a request outside the bot's address gets: on the real site it reaches KojyAI's website, not the bot. */
export const OUTSIDE_BOT_ADDRESS = "Not found: this is outside the bot's web address";

/**
 * Sends one request on and passes its answer back. A bot's server can break
 * off half-way or send a malformed answer (more bytes than its Content-Length,
 * a bad chunk): Node then reports an error while part of the answer is still
 * on its way to the page. Ending the reply there as well writes after the end,
 * an uncaught error that stopped the whole runner, and every bot with it
 * (2026-12-19). So: nothing sent yet, an error page; half sent, the
 * connection is cut, as it would be for a visitor; all received, it's left to finish.
 */
function relay(req: http.IncomingMessage, res: http.ServerResponse, options: http.RequestOptions, headersFor: (r: http.IncomingMessage) => http.OutgoingHttpHeaders, sorry: string): void {
  let answer: http.IncomingMessage | null = null;
  const out = http.request(options, (r) => {
    answer = r;
    r.on("error", () => res.destroy());
    try {
      res.writeHead(r.statusCode ?? 502, headersFor(r));
    } catch { // a status or header Node won't send on
      r.resume();
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end(sorry);
      return;
    }
    r.pipe(res);
  });
  out.on("timeout", () => out.destroy(new Error("timeout")));
  out.on("error", () => {
    if (answer?.complete || res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(sorry);
  });
  // The page went away: no reason to keep the bot busy with it. (Its own errors end here, never in the runner.)
  res.on("error", () => out.destroy());
  res.on("close", () => { if (!res.writableFinished) out.destroy(); });
  req.on("error", () => out.destroy());
  req.pipe(out);
}

const NOT_ANSWERING = "The bot isn't answering on its web port.";

/**
 * The bot's web server as the owner sees it at its real link: under
 * /b/<key>/ (anything outside it is "not found", as it is on the website), with
 * the same sandbox and headers the API's bot pages get. Kojy's page checks
 * open this, not the bare port, so a page that only works at the bare port
 * (e.g. fetch("/api/…") from the site's root) fails here too.
 */
export function startBotMirror(botPort: number, key: string | null): Promise<{ port: number; close: () => void }> {
  if (key === null) return startOwnSiteMirror(botPort);
  const prefix = `/b/${key}`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === prefix) { res.writeHead(302, { location: `${prefix}/${url.search}` }).end(); return; }
    if (!url.pathname.startsWith(`${prefix}/`)) {
      // Readable by the sandboxed page, so its checks see a plain 404 (not a cross-site block).
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...BOT_PAGE_CORS }).end(`${OUTSIDE_BOT_ADDRESS} (${prefix}/), so on the real site it goes to KojyAI's website, not the bot.`);
      return;
    }
    const preflight = botPreflight(req.method ?? "GET", req.headers["access-control-request-method"], req.headers["access-control-request-headers"]);
    if (preflight) { res.writeHead(204, { ...BOT_PAGE_HEADERS, ...preflight }).end(); return; }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !HOP.has(k)) headers[k] = v;
    headers["x-forwarded-prefix"] = prefix;
    const target = { host: "127.0.0.1", port: botPort, path: url.pathname.slice(prefix.length) + url.search, method: req.method, headers, timeout: 30_000 };
    relay(req, res, target, (r) => {
      const back: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP.has(k) && !DROP_FROM_BOT.has(k)) back[k] = v;
      Object.assign(back, BOT_PAGE_HEADERS, BOT_PAGE_CORS);
      const loc = typeof back.location === "string" ? back.location : "";
      if (loc.startsWith("/") && !loc.startsWith("//")) back.location = `${prefix}${loc}`;
      return back;
    }, NOT_ANSWERING);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() }));
  });
}

/** Headers the bot may not send at its own address. */
const DROP_AT_OWN_SITE = new Set(["set-cookie2", "strict-transport-security"]);

/**
 * The bot's own address (https://<key>.<BOT_SITE_DOMAIN>/): its pages at the
 * root, as their own website (no sandbox), with the headers the API sets there.
 */
function startOwnSiteMirror(botPort: number): Promise<{ port: number; close: () => void }> {
  const server = http.createServer((req, res) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !HOP.has(k)) headers[k] = v;
    headers["x-forwarded-proto"] = "https";
    relay(req, res, { host: "127.0.0.1", port: botPort, path: req.url ?? "/", method: req.method, headers, timeout: 30_000 }, (r) => {
      const back: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP.has(k) && !DROP_AT_OWN_SITE.has(k)) back[k] = v;
      return Object.assign(back, BOT_SITE_HEADERS);
    }, NOT_ANSWERING);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() }));
  });
}

const isLoopbackHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";

/** The proxy Chromium goes through. `localPorts`: loopback ports the page may reach. */
export function startEgressProxy(localPorts: Set<number>, allow: (ip: string) => boolean = (ip) => !isPrivateAddress(ip)): Promise<{ port: number; close: () => void; blocked: string[] }> {
  const blocked: string[] = [];
  const lookup = publicOnly(allow);
  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => s.destroy()); };

  /** Whether host:port may be reached; a reason when not. */
  const verdict = (host: string, port: number): string | null => {
    if (isLoopbackHost(host.toLowerCase())) return localPorts.has(port) ? null : `port ${port} on this server`;
    if (net.isIP(host) && isPrivateAddress(host)) return "a private address";
    if (port !== 80 && port !== 443) return `port ${port}`;
    return null;
  };
  const connect = (host: string, port: number): net.Socket => {
    const local = isLoopbackHost(host.toLowerCase());
    return net.connect({ host: local ? "127.0.0.1" : host, port, ...(local ? {} : { lookup: lookup }) });
  };

  const server = http.createServer((req, res) => {
    let u: URL;
    try { u = new URL(req.url ?? ""); } catch { res.writeHead(400).end(); return; }
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    const why = u.protocol === "http:" ? verdict(u.hostname, port) : "not http";
    if (why) { blocked.push(`${u.hostname}: ${why}`); res.writeHead(403).end("Blocked"); return; }
    const local = isLoopbackHost(u.hostname.toLowerCase());
    const headers = { ...req.headers }; delete headers["proxy-connection"];
    relay(req, res, { host: local ? "127.0.0.1" : u.hostname, port, path: u.pathname + u.search, method: req.method, headers, ...(local ? {} : { lookup: lookup }), timeout: 20_000 }, (r) => r.headers, "");
  });
  server.on("connection", track);
  server.on("connect", (req, client: net.Socket, head) => {
    const [host = "", p = "443"] = (req.url ?? "").split(/:(?=\d+$)/);
    const port = Number(p);
    const why = verdict(host.replace(/^\[|\]$/g, ""), port);
    if (why) { blocked.push(`${host}: ${why}`); client.end("HTTP/1.1 403 Blocked\r\n\r\n"); return; }
    const upstream = connect(host.replace(/^\[|\]$/g, ""), port);
    track(upstream);
    upstream.setTimeout(30_000, () => upstream.destroy());
    upstream.once("connect", () => { client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
    upstream.once("error", () => { if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      port: (server.address() as net.AddressInfo).port, blocked,
      close: () => { server.close(); for (const s of sockets) s.destroy(); },
    }));
  });
}

/** Where Chromium is: KOJY_CHROMIUM, the system package, or Playwright's own download. */
export function chromiumPath(): string | undefined {
  const env = process.env.KOJY_CHROMIUM?.trim();
  if (env) return env;
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) if (existsSync(p)) return p;
  const pw = process.env.PLAYWRIGHT_BROWSERS_PATH ?? "/opt/pw-browsers";
  for (const p of ["chromium/chrome-linux64/chrome", "chromium/chrome-linux/chrome"]) if (existsSync(path.join(pw, p))) return path.join(pw, p);
  return undefined;
}

export class BrowserUnavailable extends Error {}

/** Free memory the browser needs before it starts (MB). Full Chromium peaks around 550 MB. */
const BROWSER_MIN_FREE_MB = Math.max(0, Number(process.env.KOJY_BROWSER_MIN_FREE_MB ?? 700) || 0);

/** Memory the server can still hand out, in MB (MemAvailable; free memory where that's missing). */
export function availableMemoryMb(meminfo?: string): number {
  try {
    const text = meminfo ?? readFileSync("/proc/meminfo", "utf8");
    const kb = /^MemAvailable:\s+(\d+)\s*kB/m.exec(text)?.[1];
    if (kb) return Math.floor(Number(kb) / 1024);
  } catch { /* not Linux: fall through */ }
  return Math.floor(os.freemem() / 1024 / 1024);
}

/** Why the browser can't start right now for lack of memory, or null when it can. */
export function memoryProblem(availableMb = availableMemoryMb(), needMb = BROWSER_MIN_FREE_MB): string | null {
  if (availableMb >= needMb) return null;
  return `The server is low on memory right now (${availableMb} MB free, the browser needs about ${needMb} MB), `
    + "so the browser didn't start, to keep the bots running. Try again in a few minutes, or carry on without it.";
}

export interface BrowserSession {
  browser: Browser;
  /** Loopback ports the page may reach (add the bot's web port before opening a page). */
  allowPort: (port: number) => void;
  /** Origin of the project's static server, once started. */
  staticOrigin: () => Promise<string>;
  /** Origin of a copy of the bot's real web address (open `${origin}/b/<key>/…`). */
  /** `key` null: as at the bot's own address (its pages at the root, no sandbox). */
  botOrigin: (botPort: number, key: string | null) => Promise<string>;
  newContext: (opts?: Parameters<Browser["newContext"]>[0]) => Promise<BrowserContext>;
  blocked: string[];
  close: () => Promise<void>;
}

let busy: Promise<unknown> = Promise.resolve();

/**
 * Opens a browser for `fn` and closes everything afterwards. One at a time
 * (a browser is heavy), with a hard time limit.
 */
export function withBrowser<T>(projectRoot: string, fn: (s: BrowserSession) => Promise<T>, timeoutMs = 120_000): Promise<T> {
  const run = async (): Promise<T> => {
    const exe = chromiumPath();
    if (!exe) throw new BrowserUnavailable("No browser is installed on this server (the runner image needs Chromium: set KOJY_CHROMIUM to its path).");
    const low = memoryProblem();
    if (low) throw new BrowserUnavailable(low);
    const { chromium } = await import("playwright-core");
    const ports = new Set<number>();
    const proxy = await startEgressProxy(ports);
    let stat: Awaited<ReturnType<typeof startStaticServer>> | null = null;
    let mirror: Awaited<ReturnType<typeof startBotMirror>> | null = null;
    let browser: Browser | null = null;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = async () => {
      clearTimeout(timer);
      await browser?.close().catch(() => undefined);
      stat?.close();
      mirror?.close();
      proxy.close();
    };
    try {
      browser = await chromium.launch({
        executablePath: exe, headless: true,
        args: [
          "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--hide-scrollbars", "--force-color-profile=srgb", "--font-render-hinting=none",
          `--proxy-server=http://127.0.0.1:${proxy.port}`, "--proxy-bypass-list=<-loopback>",
        ],
      });
      const session: BrowserSession = {
        browser, blocked: proxy.blocked,
        allowPort: (p) => ports.add(p),
        staticOrigin: async () => { stat ??= await startStaticServer(projectRoot); ports.add(stat.port); return `http://127.0.0.1:${stat.port}`; },
        botOrigin: async (botPort, key) => { mirror ??= await startBotMirror(botPort, key); ports.add(mirror.port); return `http://127.0.0.1:${mirror.port}`; },
        newContext: (o) => browser!.newContext({ serviceWorkers: "block", acceptDownloads: false, ...(o ?? {}) }),
        close: cleanup,
      };
      return await Promise.race([
        fn(session),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`The browser job took longer than ${Math.round(timeoutMs / 1000)}s and was stopped.`)), timeoutMs); }),
      ]);
    } finally { await cleanup(); }
  };
  const next = busy.then(run, run);
  busy = next.catch(() => undefined);
  return next;
}
