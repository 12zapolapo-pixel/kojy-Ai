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
    const out = http.request({ host: local ? "127.0.0.1" : u.hostname, port, path: u.pathname + u.search, method: req.method, headers, ...(local ? {} : { lookup: lookup }), timeout: 20_000 }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res);
    });
    out.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    out.on("timeout", () => out.destroy());
    req.pipe(out);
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
    let browser: Browser | null = null;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = async () => {
      clearTimeout(timer);
      await browser?.close().catch(() => undefined);
      stat?.close();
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
