/** Email settings: from .env or the Status page (encrypted), and what's sent to Resend. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let server: http.Server;
let got: { auth?: string; body: Record<string, unknown> }[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: { id: "em_1" } };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      got.push({ auth: req.headers.authorization, body: JSON.parse(raw) as Record<string, unknown> });
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => new Promise((r) => server.close(r)));

async function load(env: Record<string, string> = {}) {
  vi.unstubAllEnvs();
  vi.stubEnv("RESEND_API_KEY", undefined);
  vi.stubEnv("EMAIL_FROM", undefined);
  vi.stubEnv("ENCRYPTION_KEY", "0".repeat(64));
  vi.stubEnv("KOJY_RESEND_API", `http://127.0.0.1:${(server.address() as AddressInfo).port}/emails`);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  return import("../../../packages/shared/src/email/index.js");
}
const mail = { to: "owner@example.com", subject: "Hi", text: "t", html: "<p>t</p>" };
beforeEach(() => { got = []; answer = { status: 200, body: { id: "em_1" } }; });

describe("email settings", () => {
  it("a key kept by the Status page is encrypted, turns email on, and can be taken away again", async () => {
    const e = await load();
    expect(e.emailSource()).toBeNull();
    const kept = e.storeEmail("re_secretkey123", null);
    expect(kept).not.toContain("re_secretkey123");
    e.applyStoredEmail(kept);
    expect([e.emailSource(), e.emailReady(), e.emailFrom()]).toEqual(["site", true, e.NO_DOMAIN_FROM]);
    expect(await e.sendEmail(mail)).toEqual({ ok: true, id: "em_1" });
    expect(got[0]).toMatchObject({ auth: "Bearer re_secretkey123", body: { from: e.NO_DOMAIN_FROM, to: ["owner@example.com"] } });
    e.applyStoredEmail(null);
    expect([e.emailSource(), e.emailReady()]).toEqual([null, false]);
    expect(await e.sendEmail(mail)).toMatchObject({ ok: false });
  });

  it(".env wins over the Status page", async () => {
    const e = await load({ RESEND_API_KEY: "re_fromenv", EMAIL_FROM: "Kojy <k@example.com>" });
    e.applyStoredEmail(e.storeEmail("re_other", "x@y.zz"));
    await e.sendEmail(mail);
    expect(got[0]).toMatchObject({ auth: "Bearer re_fromenv", body: { from: "Kojy <k@example.com>" } });
    e.applyStoredEmail(null);
    expect(e.emailSource()).toBe("env");
  });

  it("damaged settings, or ones from another ENCRYPTION_KEY, are as if there were none", async () => {
    const e = await load();
    e.applyStoredEmail("not json");
    e.applyStoredEmail(JSON.stringify({ key: "nonsense", from: null }));
    expect(e.emailReady()).toBe(false);
  });

  it("a refusal comes back in Resend's own words, never thrown", async () => {
    answer = { status: 403, body: { message: "You can only send testing emails to your own email address" } };
    const e = await load({ RESEND_API_KEY: "re_x12345678" });
    expect(await e.sendEmail(mail)).toEqual({ ok: false, error: "Resend answered 403: You can only send testing emails to your own email address" });
  });
});
