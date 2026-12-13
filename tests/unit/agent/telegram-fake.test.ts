/**
 * Step 33: the fake Telegram (apps/runner/src/telegramtest.py) runs a real
 * python-telegram-bot bot: commands, buttons, replies, joins, and errors.
 * Needs a python with python-telegram-bot (KOJY_TEST_TELEGRAM_PYTHON or python3); skipped otherwise.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BOT_TEMPLATES } from "../../../packages/shared/src/projects/templates.js";
import { cleanTelegramSteps, judgeDiscord, type DiscordEvent } from "../../../apps/runner/src/agent/tools.js";

const py = [process.env.KOJY_TEST_TELEGRAM_PYTHON ?? "", "python3"].filter(Boolean).find((p) => spawnSync(p, ["-c", "import telegram.ext"]).status === 0);
const SCRIPT = path.resolve("apps/runner/src/telegramtest.py");
const root = mkdtempSync(path.join(tmpdir(), "kojy-tgfake-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(code: string, steps: unknown[]): DiscordEvent[] {
  const dir = mkdtempSync(path.join(root, "b-"));
  writeFileSync(path.join(dir, "main.py"), code);
  const r = spawnSync(py!, [SCRIPT, "main.py"], { cwd: dir, encoding: "utf8", timeout: 60_000,
    env: { PATH: process.env.PATH, TELEGRAM_TOKEN: "123:test", KOJY_TELEGRAM_TEST: JSON.stringify({ steps: cleanTelegramSteps(steps) }) } });
  return r.stdout.split("\n").filter((l) => l.startsWith("KOJY_EVENT ")).map((l) => JSON.parse(l.slice(11)) as DiscordEvent);
}

describe("cleaning test_telegram steps", () => {
  it("adds the slash, keeps reply_to and private chats, drops the rest", () => {
    expect(cleanTelegramSteps([{ command: "start" }, { command: "/ban", reply_to: "bob", user: "amy" }, { message: "hi", chat: "private", admin: false }, { slash: "x" }]))
      .toEqual([{ command: "/start", user: "tester" }, { command: "/ban", reply_to: "bob", user: "amy" }, { message: "hi", chat: "private", admin: false, user: "tester" }]);
  });
});

describe.skipIf(!py)("the fake Telegram", () => {
  const starter = BOT_TEMPLATES.find((t) => t.id === "telegram-group")!.files["main.py"]!;

  it("runs the Group Helper starter: menu buttons, warnings on replies, link removal, welcomes", () => {
    const steps = [{ command: "/menu" }, { click: "📜 Rules" }, { command: "/warn spam", reply_to: "bob" }, { command: "/warn", user: "bob", admin: false },
      { message: "join https://x.example", user: "bob", admin: false }, { member_join: "carol" }];
    const events = run(starter, steps);
    const result = judgeDiscord(cleanTelegramSteps(steps), events, "", ["Bob warned (1/3)", "Welcome, Carol"], "Telegram");
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain("Commands it has: /help, /start, /menu");
    expect(result.output).toContain("[buttons: 📜 Rules, 🔗 Links, ℹ️ About]");
    expect(result.output).toContain("edited: 📜 Rules:");
    expect(result.output).toContain("Only admins can warn.");
    expect(result.output).toContain("did: deleted a message");
    expect(result.summary).toMatch(/^Tested in a fake Telegram: no errors/);
  }, 60_000);

  it("shows the bot's own traceback, and a button nobody answered", () => {
    const code = `from telegram.ext import Application, CommandHandler, CallbackQueryHandler
from telegram import InlineKeyboardButton, InlineKeyboardMarkup
async def boom(update, context):
    return 1 / 0
async def ask(update, context):
    await update.message.reply_text("Sure?", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("Yes", callback_data="y")]]))
async def yes(update, context):
    pass
app = Application.builder().token("123:test").build()
app.add_handler(CommandHandler("boom", boom))
app.add_handler(CommandHandler("ask", ask))
app.add_handler(CallbackQueryHandler(yes))
app.run_polling()
`;
    const events = run(code, [{ command: "/boom" }, { command: "/ask" }, { click: "Yes" }, { click: "No" }]);
    const result = judgeDiscord(cleanTelegramSteps([{ command: "/boom" }, { command: "/ask" }, { click: "Yes" }, { click: "No" }]), events, "", [], "Telegram");
    expect(result.ok).toBe(false);
    expect(result.output).toContain("ZeroDivisionError");
    expect(result.output).toContain('main.py", line 4, in boom');
    expect(result.output).toContain("never answered");
    expect(result.output).toContain("no button called 'No'");
  }, 60_000);

  it("says so for a program that never starts polling, or uses another library", () => {
    expect(run("print('hello')\n", [{ command: "/start" }]).map((e) => e.error).join("")).toContain("app.run_polling() was never called");
  }, 60_000);
});
