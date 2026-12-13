import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import {
  alertText, deliverAlert, discordWebhookProblem, inQuietHours, telegramProblem, timeZoneProblem, weeklyText, type AlertChannels,
} from "../../../packages/shared/src/projects/alerts.js";

const none: AlertChannels = { email: false, discordWebhook: null, telegramToken: null, telegramChatId: null, quietStart: null, quietEnd: null, timeZone: "UTC" };

describe("alert settings checks", () => {
  it("takes only real Discord webhooks, Telegram tokens and chats, and time zones", () => {
    expect(discordWebhookProblem("https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_-0123")).toBeNull();
    expect(discordWebhookProblem("https://evil.example/api/webhooks/1/abc")).toMatch(/isn't a Discord webhook/);
    expect(discordWebhookProblem("http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz")).not.toBeNull();
    expect(telegramProblem("123456789:AAEe2eTestTokenForKojyAlerts0123456789", "-1001234567890")).toBeNull();
    expect(telegramProblem("123456789:AAEe2eTestTokenForKojyAlerts0123456789", "@my_channel")).toBeNull();
    expect(telegramProblem("not a token", "1")).toMatch(/BotFather/);
    expect(telegramProblem("123456789:AAEe2eTestTokenForKojyAlerts0123456789", "hello")).toMatch(/chat is a number/);
    expect(timeZoneProblem("Europe/London")).toBeNull();
    expect(timeZoneProblem("Mars/Base")).toMatch(/isn't a time zone/);
  });
});

describe("quiet hours", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 5, 1, h, 30));
  it("holds messages inside the window, across midnight too, in the owner's time zone", () => {
    expect(inQuietHours({ ...none, quietStart: 23, quietEnd: 7 }, at(2))).toBe(true);
    expect(inQuietHours({ ...none, quietStart: 23, quietEnd: 7 }, at(23))).toBe(true);
    expect(inQuietHours({ ...none, quietStart: 23, quietEnd: 7 }, at(7))).toBe(false);
    expect(inQuietHours({ ...none, quietStart: 23, quietEnd: 7 }, at(12))).toBe(false);
    expect(inQuietHours({ ...none, quietStart: 9, quietEnd: 17 }, at(10))).toBe(true);
    expect(inQuietHours({ ...none, quietStart: 9, quietEnd: 9 }, at(9))).toBe(false); // empty window
    expect(inQuietHours(none, at(3))).toBe(false);
    // 12:30 UTC is 08:30 in New York (summer): inside 23-9 there.
    expect(inQuietHours({ ...none, quietStart: 23, quietEnd: 9, timeZone: "America/New_York" }, at(12))).toBe(true);
  });
});

describe("messages", () => {
  it("says what's wrong in plain words", () => {
    expect(alertText("down", "Shop", "").title).toBe("Shop is down");
    expect(alertText("crash_loop", "Shop", "It restarted 4 times").body).toBe("It restarted 4 times");
    expect(alertText("out_of_memory", "Shop", "").title).toContain("ran out of memory");
  });

  it("the weekly report lists each bot and gives one idea", () => {
    const w = weeklyText([
      { name: "Shop", uptime: 97.5, topCommands: [{ name: "buy", uses: 40 }, { name: "help", uses: 3 }], fixed: 1, problems: 2 },
      { name: "Quiet", uptime: 100, topCommands: [], fixed: 0, problems: 0 },
      { name: "Old", uptime: null, topCommands: [], fixed: 0, problems: 0 },
    ]);
    expect(w.body).toContain("• Shop: up 97.5% · top: buy (40), help (3) · 2 problems · Kojy fixed 1");
    expect(w.body).toContain("• Quiet: up 100%");
    expect(w.body).toContain("• Old: not running");
    expect(w.body).toMatch(/Idea: ask Kojy why Shop was down/);
  });
});

describe("deliverAlert", () => {
  const got: { url: string; body: Record<string, unknown> }[] = [];
  let server: http.Server;
  let base = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        got.push({ url: req.url ?? "", body: JSON.parse(b || "{}") });
        if (req.url?.includes("broken")) res.writeHead(401).end("Unauthorized");
        else res.writeHead(200).end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    process.env.KOJY_TELEGRAM_API = base;
  });
  afterAll(() => { server.close(); delete process.env.KOJY_TELEGRAM_API; });

  it("sends to Discord and Telegram at once and says which worked", async () => {
    const r = await deliverAlert({ ...none, discordWebhook: `${base}/discord`, telegramToken: "1:abc", telegramChatId: "42" }, { title: "Shop is down", body: "It stopped.", link: "https://kojy.example/studio/p/x" });
    expect(r.sent.sort()).toEqual(["Discord", "Telegram"]);
    expect(r.failed).toEqual([]);
    const dc = got.find((g) => g.url === "/discord")!.body as { embeds: { title: string; url: string }[]; allowed_mentions: unknown };
    expect(dc.embeds[0]!.title).toBe("Shop is down");
    expect(dc.embeds[0]!.url).toBe("https://kojy.example/studio/p/x");
    expect(dc.allowed_mentions).toEqual({ parse: [] }); // a bot's error text can't ping @everyone
    const tg = got.find((g) => g.url === "/bot1:abc/sendMessage")!.body;
    expect(tg).toMatchObject({ chat_id: "42" });
    expect(tg.text).toBe("Shop is down\nIt stopped.\nhttps://kojy.example/studio/p/x");
  });

  it("reports a refused or unreachable channel, and never throws", async () => {
    const r = await deliverAlert({ ...none, discordWebhook: `${base}/broken`, telegramToken: "1:abc", telegramChatId: "42" }, { title: "t", body: "b" });
    expect(r.sent).toEqual(["Telegram"]);
    expect(r.failed[0]!.error).toMatch(/Discord answered 401: Unauthorized/);
    const r2 = await deliverAlert({ ...none, discordWebhook: "http://127.0.0.1:1/x" }, { title: "t", body: "b" });
    expect(r2.failed[0]!.error).toMatch(/Discord couldn't be reached/);
  });

  it("no channel: nothing sent; email needs a mail service", async () => {
    expect(await deliverAlert(none, { title: "t", body: "b" })).toEqual({ sent: [], failed: [] });
    expect((await deliverAlert({ ...none, email: true }, { title: "t", body: "b" }, "a@b.c")).sent).toEqual([]);
  });
});
