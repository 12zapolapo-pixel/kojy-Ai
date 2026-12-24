/**
 * The small proxies between Kojy's browser and a bot's web server. A bot that
 * answers wrongly (2026-12-19: a player that sent more bytes than its
 * Content-Length) must never take the runner, and with it every bot, down.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import net from "node:net";
import { gzipSync } from "node:zlib";
import { startBotMirror, startEgressProxy } from "../../../apps/runner/src/agent/browser.js";

type Got = { status: number; body: string; cut: boolean; headers: http.IncomingHttpHeaders };

let uncaught: string[] = [];
const onUncaught = (e: Error) => { uncaught.push(String(e)); };
// Vitest's own listeners would fail the run at the first one; these tests count them instead.
let theirs: NodeJS.UncaughtExceptionListener[] = [];
beforeEach(() => { uncaught = []; theirs = process.listeners("uncaughtException"); process.removeAllListeners("uncaughtException"); process.on("uncaughtException", onUncaught); });
afterEach(() => { process.off("uncaughtException", onUncaught); for (const l of theirs) process.on("uncaughtException", l); });

const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as net.AddressInfo).port)));
const settle = () => new Promise((r) => setTimeout(r, 150));

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Got> {
  return new Promise((resolve) => {
    const req = http.get({ port, host: "127.0.0.1", path, agent: false, headers }, (r) => {
      const parts: Buffer[] = [];
      r.on("data", (d: Buffer) => parts.push(d));
      r.on("error", () => undefined);
      r.on("close", () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(parts).toString(), cut: !r.complete, headers: r.headers }));
    });
    req.on("error", () => resolve({ status: 0, body: "", cut: true, headers: {} }));
  });
}

/** The same bot behind each of the three proxies. */
async function throughEach(botPort: number, run: (name: string, port: number, path: string) => Promise<void>): Promise<void> {
  const own = await startBotMirror(botPort, null), shared = await startBotMirror(botPort, "k"), egress = await startEgressProxy(new Set([botPort]));
  try {
    await run("own address", own.port, "/");
    await run("/b/ link", shared.port, "/b/k/");
    await run("browser proxy", egress.port, `http://127.0.0.1:${botPort}/`);
  } finally { own.close(); shared.close(); egress.close(); }
}

const RAW: Record<string, { answer: string; end?: boolean; whole: boolean }> = {
  "more bytes than its Content-Length": { answer: "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhelloEXTRA DATA THAT DOES NOT BELONG", whole: true },
  "a broken chunk": { answer: "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nZZZ\r\nbad", whole: false },
  "two answers to one request": { answer: "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhelloHTTP/1.1 500 Oops\r\nContent-Length: 3\r\n\r\nbad", whole: true },
  "half an answer, then a hang-up": { answer: "HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\nhello", end: true, whole: false },
};

describe("a bot's web server that answers wrongly", () => {
  for (const [what, { answer, end, whole }] of Object.entries(RAW)) {
    it(`${what}: the runner lives, and the page gets what a visitor would`, async () => {
      const bot = net.createServer((s) => { s.on("error", () => undefined); s.once("data", () => { s.write(answer); if (end) setTimeout(() => s.destroy(), 30); }); });
      const port = await listen(bot);
      await throughEach(port, async (name, at, path) => {
        const r = await get(at, path);
        await settle();
        expect(uncaught, name).toEqual([]);
        // Cut off: never passed off as a whole answer (it may be cut before its first byte went out).
        expect(r.cut, name).toBe(!whole);
        if (whole) expect([r.status, r.body], name).toEqual([200, "hello"]);
      });
      bot.close();
    }, 15_000);
  }

  it("not listening at all: an error page", async () => {
    const free = net.createServer(); const port = await listen(free); await new Promise((r) => free.close(r));
    await throughEach(port, async (name, at, path) => { expect((await get(at, path)).status, name).toBe(502); });
    expect(uncaught).toEqual([]);
  });

  it("the page leaves half-way: the bot's request is dropped too", async () => {
    let dropped = 0;
    const bot = http.createServer((_req, res) => { res.write("x"); const t = setInterval(() => res.write("x".repeat(1000)), 10); res.on("close", () => { clearInterval(t); dropped++; }); });
    const port = await listen(bot);
    await throughEach(port, async (_name, at, path) => {
      await new Promise<void>((done) => { const req = http.get({ port: at, host: "127.0.0.1", path, agent: false }, (r) => { r.once("data", () => { r.destroy(); setTimeout(done, 150); }); r.on("error", () => undefined); }); req.on("error", () => undefined); });
    });
    expect(dropped).toBe(3);
    expect(uncaught).toEqual([]);
    bot.closeAllConnections(); bot.close();
  });
});

describe("a bot that compresses its pages", () => {
  it("the page still knows they're compressed", async () => {
    const bot = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); res.end(gzipSync("<h1>hi</h1>")); });
    const port = await listen(bot);
    await throughEach(port, async (name, at, path) => { expect((await get(at, path)).headers["content-encoding"], name).toBe("gzip"); });
    bot.close();
  });
});
