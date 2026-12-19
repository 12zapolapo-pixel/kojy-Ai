import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type net from "node:net";
import { botHostKey, botSiteDomain, botSiteUrl, siteCookie } from "@kojyai/shared/projects";
import { startBotMirror } from "../../../apps/runner/src/agent/browser.js";

describe("each bot's own address", () => {
  it("reads the domain only when it's a real hostname", () => {
    expect(botSiteDomain({ BOT_SITE_DOMAIN: "Kojy-AI.duckdns.org" })).toBe("kojy-ai.duckdns.org");
    expect(botSiteDomain({ BOT_SITE_DOMAIN: "*.kojy-ai.duckdns.org." })).toBe("kojy-ai.duckdns.org");
    expect(botSiteDomain({})).toBeNull();
    expect(botSiteDomain({ BOT_SITE_DOMAIN: "localhost" })).toBeNull();
    expect(botSiteDomain({ BOT_SITE_DOMAIN: "a b.com" })).toBeNull();
  });

  it("builds the link from the custom name, else the id", () => {
    expect(botSiteUrl("857c096a-a40c-4ed1-8f7d-04eaea037ee3", "ammar-videos", "kojy-ai.duckdns.org")).toBe("https://ammar-videos.kojy-ai.duckdns.org/");
    expect(botSiteUrl("857c096a-a40c-4ed1-8f7d-04eaea037ee3", null, "kojy-ai.duckdns.org")).toBe("https://857c096a-a40c-4ed1-8f7d-04eaea037ee3.kojy-ai.duckdns.org/");
    expect(botSiteUrl("x", "y", null)).toBeNull();
  });

  it("finds the bot from the Host, and nothing else", () => {
    const d = "kojy-ai.duckdns.org";
    expect(botHostKey("Ammar-Videos.kojy-ai.duckdns.org:443", d)).toBe("ammar-videos");
    expect(botHostKey("857c096a-a40c-4ed1-8f7d-04eaea037ee3.kojy-ai.duckdns.org", d)).toBe("857c096a-a40c-4ed1-8f7d-04eaea037ee3");
    expect(botHostKey("kojy-ai.duckdns.org", d)).toBeNull(); // the website itself
    expect(botHostKey("a.b.kojy-ai.duckdns.org", d)).toBeNull();
    expect(botHostKey("evil-kojy-ai.duckdns.org", d)).toBeNull();
    expect(botHostKey("x.kojy-ai.duckdns.org", d)).toBeNull(); // too short for a name
    expect(botHostKey("api:3001", d)).toBeNull();
    expect(botHostKey("ammar-videos.kojy-ai.duckdns.org", null)).toBeNull();
  });

  it("keeps a bot's cookies to its own address", () => {
    expect(siteCookie("s=1; Domain=kojy-ai.duckdns.org; Path=/; HttpOnly")).toBe("s=1; Path=/; HttpOnly");
  });
});

describe("Kojy's copy of a bot's own address", () => {
  let bot: http.Server; let mirror: { port: number; close: () => void }; let base = "";
  beforeAll(async () => {
    bot = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-security-policy": "frame-src https://www.youtube.com", "strict-transport-security": "max-age=1" });
      res.end(`bot saw ${req.url} prefix ${req.headers["x-forwarded-prefix"] ?? "-"}`);
    });
    await new Promise<void>((r) => bot.listen(0, "127.0.0.1", () => r()));
    mirror = await startBotMirror((bot.address() as net.AddressInfo).port, null);
    base = `http://127.0.0.1:${mirror.port}`;
  });
  afterAll(() => { mirror.close(); bot.close(); });

  it("serves the bot at the root, without the sandbox, sending a referrer", async () => {
    const r = await fetch(`${base}/api/x?q=1`);
    expect(await r.text()).toBe("bot saw /api/x?q=1 prefix -");
    expect(r.headers.get("content-security-policy")).toBe("frame-src https://www.youtube.com"); // the bot's own, no sandbox
    expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(r.headers.get("strict-transport-security")).toBeNull();
  });
});
