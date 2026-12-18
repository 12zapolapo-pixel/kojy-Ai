import { describe, expect, it } from "vitest";
import { BOT_PAGE_CORS, BOT_PAGE_CSP, botPreflight, scopeCookie } from "../../apps/api/src/modules/projects/webSafety.js";

const P = "/b/0b6f8a4e-1d2c-4f3a-9b8e-7c6d5e4f3a2b";

describe("bot web pages are kept away from the website (security S3)", () => {
  it("sandboxes the page without same-origin", () => {
    expect(BOT_PAGE_CSP).toMatch(/^sandbox /);
    expect(BOT_PAGE_CSP).toContain("allow-scripts");
    expect(BOT_PAGE_CSP).not.toContain("allow-same-origin");
    expect(BOT_PAGE_CSP).not.toContain("allow-top-navigation");
  });

  it("keeps the bot's cookies under its own path, with no Domain", () => {
    expect(scopeCookie("sid=abc; Path=/; HttpOnly; SameSite=Lax", P)).toBe(`sid=abc; Path=${P}/; HttpOnly; SameSite=Lax`);
    expect(scopeCookie("sid=abc", P)).toBe(`sid=abc; Path=${P}/`);
    expect(scopeCookie("sid=abc; Domain=.kojy.example; path=/admin; Secure", P)).toBe(`sid=abc; Path=${P}/admin; Secure`);
    expect(scopeCookie("sid=abc; Path=/../../studio", P)).toBe(`sid=abc; Path=${P}/`);
    expect(scopeCookie("sid=abc; Path=relative", P)).toBe(`sid=abc; Path=${P}/`);
  });

  it("lets the sandboxed page read its own files, without credentials", () => {
    expect(BOT_PAGE_CORS["access-control-allow-origin"]).toBe("*");
    expect(Object.keys(BOT_PAGE_CORS)).not.toContain("access-control-allow-credentials");
  });

  it("answers the browser's preflight itself, with only plain header names", () => {
    expect(botPreflight("GET", undefined, undefined)).toBeNull();
    expect(botPreflight("OPTIONS", undefined, undefined)).toBeNull();
    const h = botPreflight("OPTIONS", "POST", "Content-Type, X-Thing, Cookie, Authorization, bad\r\nset-cookie: x")!;
    expect(h["access-control-allow-origin"]).toBe("*");
    expect(h["access-control-allow-headers"]).toBe("content-type, x-thing");
    expect(h["access-control-allow-credentials"]).toBeUndefined();
  });
});
