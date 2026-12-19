import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type net from "node:net";
import { OUTSIDE_BOT_ADDRESS, startBotMirror } from "../../../apps/runner/src/agent/browser.js";
import { outsideAddressNote } from "../../../apps/runner/src/agent/pageTools.js";

let bot: http.Server; let mirror: { port: number; close: () => void }; let base = "";

beforeAll(async () => {
  bot = http.createServer((req, res) => {
    if (req.url === "/old") { res.writeHead(302, { location: "/new" }).end(); return; }
    res.writeHead(200, { "content-type": "text/plain", "content-security-policy": "default-src *", "access-control-allow-credentials": "true" });
    res.end(`bot saw ${req.url} prefix ${req.headers["x-forwarded-prefix"]}`);
  });
  await new Promise<void>((r) => bot.listen(0, "127.0.0.1", () => r()));
  mirror = await startBotMirror((bot.address() as net.AddressInfo).port, "my-site");
  base = `http://127.0.0.1:${mirror.port}`;
});
afterAll(() => { mirror.close(); bot.close(); });

describe("Kojy's copy of a bot's real web address", () => {
  it("serves the bot under /b/<key>/ with the bot pages' sandbox and headers", async () => {
    const r = await fetch(`${base}/b/my-site/api/x?q=1`);
    expect(await r.text()).toBe("bot saw /api/x?q=1 prefix /b/my-site");
    expect(r.headers.get("content-security-policy")).toMatch(/^sandbox /);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-credentials")).toBeNull();
    expect(r.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });

  it("answers 'not found' outside the bot's address, as the website would", async () => {
    const r = await fetch(`${base}/api/x`);
    expect(r.status).toBe(404);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.text()).toContain(OUTSIDE_BOT_ADDRESS);
  });

  it("keeps redirects under the address and adds the last slash", async () => {
    expect((await fetch(`${base}/b/my-site/old`, { redirect: "manual" })).headers.get("location")).toBe("/b/my-site/new");
    expect((await fetch(`${base}/b/my-site?x=1`, { redirect: "manual" })).headers.get("location")).toBe("/b/my-site/?x=1");
  });

  it("answers preflight checks itself", async () => {
    const r = await fetch(`${base}/b/my-site/api/x`, { method: "OPTIONS", headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-headers")).toBe("content-type");
  });
});

describe("telling Kojy a request left the bot's address", () => {
  it("names root requests, and stays quiet for the bot's own", () => {
    expect(outsideAddressNote(["404 /api/trending", "404 /api/trending", "404 /favicon.ico"], "my-site")).toMatch(/^✗ \/api\/trending, \/favicon\.ico were asked for from the site's root/);
    expect(outsideAddressNote(["net::ERR_FAILED /api/items.json?x=1"], "my-site")).toMatch(/\/api\/items\.json was asked for/);
    expect(outsideAddressNote(["404 /b/my-site/missing.png", "net::ERR_FAILED https://cdn.example/y"], "my-site")).toBeNull();
    expect(outsideAddressNote([], "my-site")).toBeNull();
  });
});

describe("players that won't play", async () => {
  const { mediaProblems, FIX_CHECK_NOTE } = await import("../../../apps/runner/src/agent/pageTools.js");
  it("reports failed, empty and not-yet-loaded players, and nothing for working ones", () => {
    expect(mediaProblems([{ tag: "video", src: "/b/x/v.mp4", error: 4, ready: 0, net: 3 }])[0]).toMatch(/^✗ A <video> \(\/b\/x\/v\.mp4\) failed to load: the source can't be played/);
    expect(mediaProblems([{ tag: "video", src: "", error: 0, ready: 0, net: 3 }])[0]).toMatch(/no playable source/);
    expect(mediaProblems([{ tag: "audio", src: "a.wav", error: 0, ready: 0, net: 2 }])[0]).toMatch(/^⚠ A <audio> \(a\.wav\) hasn't loaded any data yet/);
    expect(mediaProblems([{ tag: "audio", src: "a.wav", error: 0, ready: 4, net: 1 }])).toEqual([]);
  });
  it("tells Kojy a fallback or sample isn't a fix", () => {
    expect(FIX_CHECK_NOTE).toMatch(/fallback, sample, placeholder or "simulated" result is not a fix/);
  });
});
