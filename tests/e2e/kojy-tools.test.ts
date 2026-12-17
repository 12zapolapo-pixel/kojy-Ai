/**
 * One scripted test per Kojy tool, on the real running stack (API, runner,
 * scripts/fake-llm.mjs). Each tool is called the way the AI would call it
 * and its answer is checked: it ran (never "Tool error: …"), it succeeded or
 * failed as it should, and it said the right kind of thing.
 *
 * Tools run in a few scripted chats (one per group) for speed; each tool is
 * still its own test. Two bots: a Highrise bot from the economy template and
 * a small discord.py bot. Skips unless KOJY_E2E=1 and the stack answers.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiClient, introDone, kojyIdle, lastMessageId, messagesAfter, runScript, stackUp, testAccount, type ChatMessage } from "../helpers/liveStack.js";

const up = await stackUp();
const test = up ? it : it.skip;

let api: ApiClient;
let cleanup = async () => undefined as void;
const bots: Record<"highrise" | "discord" | "telegram", string> = { highrise: "", discord: "", telegram: "" };
const TELEGRAM_BOT = `import os
from telegram.ext import Application, CommandHandler
async def start(update, context):
    await update.message.reply_text("hello from telegram")
app = Application.builder().token(os.environ["TELEGRAM_TOKEN"]).build()
app.add_handler(CommandHandler("start", start))
app.run_polling()
`;

interface Step {
  tool: string;
  args?: Record<string, unknown>;
  /** Whether it should succeed; null: either is fine (depends on the network or the machine). */
  ok?: boolean | null;
  /** Must appear in its summary or answer. */
  match?: RegExp;
  label?: string;
}
interface Group { name: string; bot: keyof typeof bots; steps: Step[] }

const DISCORD_BOT = `import os
import discord
from discord.ext import commands

intents = discord.Intents.default()
intents.message_content = True
bot = commands.Bot(command_prefix="!", intents=intents)


@bot.tree.command(name="ping", description="Replies with pong")
async def ping(interaction: discord.Interaction):
    await interaction.response.send_message("pong")


@bot.command()
async def hello(ctx):
    await ctx.send("hi there")


bot.run(os.environ["DISCORD_TOKEN"])
`;

const MAKE_DB = "import os\nimport sqlite3\nos.makedirs('data', exist_ok=True)\nc = sqlite3.connect('data/game.db')\nc.execute('create table if not exists players(name text, coins int)')\nc.execute('delete from players')\nc.executemany('insert into players values (?, ?)', [('amy', 5), ('bo', 7)])\nc.commit()\nprint('made', c.execute('select count(*) from players').fetchone()[0])\n";

const GROUPS: Group[] = [
  {
    name: "files", bot: "highrise", steps: [
      { tool: "list_files", match: /bot\.py/ },
      { tool: "list_commands", match: /!give <name> <amount> — bot\.py:\d+/ },
      { tool: "test_commands", match: /5 commands tried: 5 passed[\s\S]*✅ !give amy 1/ },
      { tool: "safe_refactor", args: { step: "start" }, match: /Saved the code and tested 5 commands \(5 work\)/ },
      { tool: "safe_refactor", args: { step: "finish" }, match: /Same results before and after/ },
      { tool: "report_card", match: /Report card: (all green|\d+ ❌)[\s\S]*Commands: . 5 ✅/ },
      { tool: "read_file", args: { path: "bot.py", start_line: 1, end_line: 15 }, match: /bot\.py/ },
      { tool: "search_code", args: { pattern: "DAILY_BONUS" }, match: /bot\.py:\d+/ },
      { tool: "write_file", args: { path: "helpers.py", content: "def double(n):\n    return n * 2\n" } },
      { tool: "append_file", args: { path: "helpers.py", content: "\n\ndef triple(n):\n    return n * 3\n" } },
      { tool: "edit_file", args: { path: "helpers.py", old_text: "return n * 3", new_text: "return 3 * n" } },
      { tool: "multi_edit", args: { path: "helpers.py", edits: [{ old_text: "def double(n):", new_text: "def twice(n):" }, { old_text: "def triple(n):", new_text: "def thrice(n):" }] } },
      { tool: "edit_lines", args: { path: "helpers.py", start_line: 1, end_line: 1, first_line: "def twice(n):", new_text: "def double(n):" } },
      { tool: "move_file", args: { from: "helpers.py", to: "lib/helpers.py" } },
      { tool: "delete_file", args: { path: "lib/helpers.py" } },
      { tool: "undo_changes", match: /changed back|Nothing to undo/ },
    ],
  },
  {
    name: "understanding and changing code", bot: "highrise", steps: [
      { tool: "outline_file", args: { path: "bot.py" }, match: /EconomyBot/ },
      { tool: "find_symbol", args: { name: "DAILY_BONUS" }, match: /Defined/ },
      { tool: "rename_symbol", args: { old_name: "DAILY_BONUS", new_name: "DAILY_REWARD" }, match: /DAILY_REWARD/ },
      { tool: "replace_in_files", args: { find: "DAILY_REWARD", replace: "DAILY_BONUS" }, match: /Replaced/ },
      { tool: "show_changes", match: /diff|Nothing differs|No changes/ },
      { tool: "restore_file", args: { path: "bot.py" }, ok: null },
      { tool: "check_code", match: /check/i },
      { tool: "lint_code", ok: null, match: /Code review/ },
      { tool: "format_code", args: { path: "bot.py" }, ok: null },
      { tool: "type_check", ok: null, match: /Type check/i },
      { tool: "code_metrics", match: /Code metrics/ },
      { tool: "trace_error", ok: null },
      { tool: "load_tools", args: { group: "data" }, ok: null },
    ],
  },
  {
    name: "running code", bot: "highrise", steps: [
      { tool: "run_python", args: { code: "print(6 * 7)" }, match: /42/ },
      { tool: "run_command", args: { command: "ls" }, match: /bot\.py/ },
      { tool: "call_function", args: { module: "bot", function: "chunks", args: ["hello world again", 8] }, match: /hello/ },
      { tool: "write_file", args: { path: "tests/test_chunks.py", content: "from bot import chunks\n\n\ndef test_short_text_is_one_chunk():\n    assert list(chunks('hi', 10)) == ['hi']\n" }, label: "a unit test" },
      { tool: "run_unit_tests", match: /pass/i },
      { tool: "profile_code", args: { module: "bot", function: "chunks", args: ["word " + "x".repeat(10), 4], repeat: 20 }, ok: null, match: /\S/ },
      { tool: "benchmark", args: { setup: "data = list(range(n))", code: "result = sum(data)", baseline: "result = 0\nfor x in data: result += x", sizes: [100, 1000], seconds: 1 }, ok: null, match: /\S/ },
      { tool: "inspect_package", args: { target: "highrise.BaseBot" }, match: /BaseBot/ },
      { tool: "add_package", args: { name: "six" }, ok: null, match: /six/ },
      { tool: "update_packages", ok: null, match: /up to date|newest version|Updated|old versions|didn't install/ },
      { tool: "connect_radio", match: /kojy_radio\.play.*room settings → Radio/s },
      { tool: "fetch_url", args: { url: "https://pypi.org/pypi/six/json" }, ok: null },
      { tool: "http_request", args: { url: "https://pypi.org/pypi/six/json" }, ok: null },
      { tool: "web_search", args: { query: "python sqlite3 module" }, ok: null, match: /Searched|search/i },
    ],
  },
  {
    name: "the bot's data", bot: "highrise", steps: [
      { tool: "run_python", args: { code: MAKE_DB }, match: /made 2/, label: "makes a database" },
      { tool: "query_data", match: /players/ },
      { tool: "query_data", args: { sql: "select name, coins from players order by name", db: "data/game.db" }, match: /amy/, label: "a SELECT" },
      { tool: "modify_data", args: { sql: "update players set coins = 9 where name = 'amy'", db: "data/game.db" }, match: /1 row|changed|updated/i },
      { tool: "optimize_query", args: { sql: "select * from players where name = 'amy'", db: "data/game.db" }, ok: null, match: /\S/ },
      { tool: "open_panel", args: { panel: "data" }, match: /panel/i },
    ],
  },
  {
    name: "the bot and its room", bot: "highrise", steps: [
      { tool: "find_env_vars", ok: null, match: /\S/ },
      { tool: "test_secrets", ok: null },
      { tool: "set_entrypoint", args: { entrypoint: "bot:EconomyBot" } },
      { tool: "test_in_room", args: { chat: ["!balance"], join: true }, ok: null, match: /room|tester|said|chat/i },
      { tool: "save_test", args: { name: "shows the balance", chat: ["!balance"], join: true, expect: ["coins"] }, ok: null },
      { tool: "run_saved_tests", ok: null, match: /test/i },
      { tool: "find_emotes", args: { query: "wave" }, match: /wave/i },
      { tool: "room_activity", ok: null },
      { tool: "get_logs", ok: null },
      { tool: "wait_for_logs", args: { text: "this text never appears", seconds: 2 }, ok: false },
      { tool: "bot_resources", args: { seconds: 1 }, ok: null },
      { tool: "bot_control", args: { action: "stop" }, ok: null },
      { tool: "git", args: { action: "status" }, ok: null },
      { tool: "remember", args: { note: "The owner wants short replies." } },
      { tool: "update_todo", args: { items: [{ step: "Add a shop" }, { step: "Test it", done: false }] } },
    ],
  },
  {
    name: "a plan the owner approves", bot: "highrise", steps: [
      { tool: "propose_plan", args: { title: "A shop", steps: ["Add a shop command", "Save items", "Test it in the room"] }, ok: null },
    ],
  },
  {
    name: "Discord", bot: "discord", steps: [
      { tool: "discord_check", ok: null, match: /Discord/ },
      { tool: "test_discord", args: { steps: [{ slash: "ping" }, { command: "!hello" }], expect: ["pong", "hi there"] }, match: /pong/ },
      // Before request_secrets: that one waits for the owner and ends the turn.
      // A bot started with "run: …" gets a real link to its pages (no made-up Preview button).
      { tool: "web_address", args: { on: true }, match: /web address is on: \S*\/b\/[\w-]+/ },
      { tool: "web_address", match: /web address is on/ },
      { tool: "web_address", args: { on: false }, match: /web address is off/ },
      { tool: "request_secrets", args: { secrets: [{ name: "DISCORD_TOKEN", description: "Your bot's token, from the Discord developer portal → Bot → Reset Token." }] }, ok: null },
    ],
  },
  {
    name: "Telegram", bot: "telegram", steps: [
      { tool: "test_telegram", args: { steps: [{ command: "/start" }], expect: ["hello from telegram"] }, match: /fake Telegram: no errors/ },
    ],
  },
  {
    // Kojy's eyes, designs and videos. Tools that need only the project must
    // work; ones that need Chromium, ffmpeg or the internet must at least
    // answer in plain words (ok: null) instead of a tool error.
    name: "pictures, pages and videos", bot: "telegram", steps: [
      { tool: "design_direction", args: { topic: "Highrise bot dashboard" }, match: /\S/ },
      { tool: "write_file", args: { path: "site/index.html", content: "<!doctype html><html><body><h1>Kojy e2e</h1><img src=\"../assets/img/dot.png\" alt=\"dot\"></body></html>" } },
      { tool: "run_python", args: { code: "import struct, zlib, os\nos.makedirs('assets/img', exist_ok=True)\nc = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))\nraw = b'\\x00\\xff\\x80\\x00' * 1\nopen('assets/img/dot.png', 'wb').write(b'\\x89PNG\\r\\n\\x1a\\n' + c(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)) + c(b'IDAT', zlib.compress(raw)) + c(b'IEND', b''))\nprint('wrote dot.png')" }, match: /wrote dot\.png/ },
      { tool: "view_image", args: { path: "assets/img/dot.png", show_owner: false }, ok: null, match: /\S/ },
      { tool: "check_images", args: { folder: "site" }, ok: null, match: /\S/ },
      { tool: "screenshot", args: { file: "site/index.html", show_owner: false, look: false }, ok: null, match: /\S/ },
      { tool: "record_page", args: { file: "site/index.html", seconds: 2, show_owner: false }, ok: null, match: /\S/ },
      { tool: "video_kit", match: /scene/ },
      { tool: "video_frames", args: { times: [0.5, 3] }, ok: null, match: /\S/ },
      { tool: "render_video", args: { preview: true, seconds: 1, show_owner: false }, ok: null, match: /\S/ },
      { tool: "image_search", args: { query: "mountain lake", count: 2 }, ok: null, match: /\S/ },
      { tool: "download_image", args: { url: "https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png", view: false }, ok: null, match: /\S/ },
      { tool: "github_search", args: { query: "discord bot python", kind: "repos" }, ok: null, match: /\S/ },
      { tool: "github_read", args: { repo: "python/cpython", action: "info" }, ok: null, match: /\S/ },
    ],
  },
];

beforeAll(async () => {
  if (!up) return;
  const acct = await testAccount("e2e-tools");
  api = acct.api;
  cleanup = async () => {
    for (const id of Object.values(bots)) if (id) await api.call("projects.delete", { id });
    await acct.cleanup();
  };
  const hr = await api.call<{ id: string }>("projects.create", { name: "E2E Highrise", templateId: "economy" });
  if (hr.error) throw new Error(hr.error.message);
  bots.highrise = hr.data.id;
  // A bot made from a template gets Kojy's introduction by itself; let it
  // finish, or the first script would be answered in the middle of it.
  await introDone(api, bots.highrise);
  const dc = await api.call<{ id: string }>("projects.create", { name: "E2E Discord" });
  if (dc.error) throw new Error(dc.error.message);
  bots.discord = dc.data.id;
  await api.call("projects.writeFile", { id: bots.discord, path: "main.py", content: DISCORD_BOT });
  await api.call("projects.writeFile", { id: bots.discord, path: "requirements.txt", content: "discord.py\n" });
  await api.call("projects.update", { id: bots.discord, entrypoint: "run: python main.py" });
  const tg = await api.call<{ id: string }>("projects.create", { name: "E2E Telegram" });
  if (tg.error) throw new Error(tg.error.message);
  bots.telegram = tg.data.id;
  await api.call("projects.writeFile", { id: bots.telegram, path: "main.py", content: TELEGRAM_BOT });
  await api.call("projects.writeFile", { id: bots.telegram, path: "requirements.txt", content: "python-telegram-bot>=21,<23\n" });
  await api.call("projects.update", { id: bots.telegram, entrypoint: "run: python main.py" });
});
afterAll(async () => { if (up) await cleanup(); });

/** Each step's answer: the next tool result with that tool's name. */
function pair(steps: Step[], results: ChatMessage[]): (ChatMessage | undefined)[] {
  let at = 0;
  return steps.map((s) => {
    const i = results.findIndex((r, k) => k >= at && r.tool === s.tool);
    if (i < 0) return undefined;
    at = i + 1;
    return results[i];
  });
}

const covered = new Set(GROUPS.flatMap((g) => g.steps.map((s) => s.tool)));

for (const group of GROUPS) {
  describe(group.name, () => {
    let answers: (ChatMessage | undefined)[] = [];
    beforeAll(async () => {
      if (!up) return;
      const r = await runScript(api, bots[group.bot], [...group.steps.map((s) => [s.tool, s.args ?? {}]), "ok"], 600_000);
      answers = pair(group.steps, r.tools);
    }, 620_000);

    group.steps.forEach((step, i) => {
      test(`${step.tool}${step.label ? ` (${step.label})` : ""}`, () => {
        const a = answers[i];
        expect(a, `${step.tool} gave no answer`).toBeDefined();
        const said = `${a!.summary ?? ""}\n${a!.content}`;
        expect(a!.content, said).not.toMatch(/^Tool error:/);
        if (step.ok !== null) expect(a!.ok, said.slice(0, 600)).toBe(step.ok ?? true);
        if (step.match) expect(said).toMatch(step.match);
      });
    });
  });
}

/** Waits until the test room's lines match `re` (or fails after `ms`). */
async function roomSays(id: string, re: RegExp, ms = 90_000): Promise<string> {
  const end = Date.now() + ms;
  let text = "";
  while (Date.now() < end) {
    const r = await api.call<{ lines: Array<{ kind: string; text: string; data?: Record<string, unknown> }> }>("projects.testRoomLines", { id, after: 0 }, "query");
    text = (r.data?.lines ?? []).map((l) => `${l.kind}: ${l.text} ${l.data ? JSON.stringify(l.data) : ""}`).join("\n");
    if (re.test(text)) return text;
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`The test room never showed ${re}:\n${text.slice(-3000)}`);
}

describe("the test room in the browser", () => {
  test("Highrise: chat as amy, then save and replay", async () => {
    if (!up) return;
    const id = bots.highrise!;
    const start = await api.call("projects.testRoomStart", { id });
    expect(start.error).toBeUndefined();
    await roomSays(id, /The bot is in the test room/);
    await api.call("projects.testRoomSend", { id, event: { type: "chat", message: "!daily", user: "amy" } });
    await roomSays(id, /amy says: !daily[\s\S]*action: say: .*amy claimed/);
    expect((await api.call("projects.testRoomSave", { id, name: "e2e daily" })).data).toEqual({ saved: "e2e daily" });
    await api.call("projects.testRoomReplay", { id });
    await roomSays(id, /Replaying 1 step[\s\S]*amy claimed/);
    expect((await api.call("projects.testRoomStop", { id })).data).toEqual({ stopped: true });
  }, 240_000);

  test("Discord: a slash command and a prefix message in the fake server", async () => {
    if (!up) return;
    const id = bots.discord!;
    expect((await api.call("projects.testRoomStart", { id })).error).toBeUndefined();
    await roomSays(id, /"kind":"ready"/);
    await api.call("projects.testRoomSend", { id, event: { slash: "ping", user: "amy" } });
    await roomSays(id, /"content":"pong"/);
    await api.call("projects.testRoomSend", { id, event: { message: "!hello", user: "bob" } });
    await roomSays(id, /"content":"hi there"/);
    await api.call("projects.testRoomStop", { id });
  }, 240_000);
});

describe("a better chat (step 22)", () => {
  test("search finds an old answer", async () => {
    if (!up) return;
    const id = bots.highrise!;
    await runScript(api, id, ["The magic word is xyzzy-42."]);
    const found = await api.query<{ role: string; snippet: string }[]>("projects.chatSearch", { id, q: "xyzzy-42" });
    expect(found.data.some((r) => r.role === "assistant" && r.snippet.includes("xyzzy-42"))).toBe(true);
  }, 180_000);

  test("what Kojy knows: add, correct and delete a note", async () => {
    if (!up) return;
    const id = bots.highrise!;
    type Note = { id: number; content: string; source: string };
    expect((await api.call("projects.memorySave", { id, content: "The currency is gold bars" })).error).toBeUndefined();
    const note = (await api.query<Note[]>("projects.memories", { id })).data.find((n) => n.content === "The currency is gold bars")!;
    expect(note.source).toBe("owner");
    await api.call("projects.memorySave", { id, memoryId: note.id, content: "The currency is silver coins" });
    expect((await api.query<Note[]>("projects.memories", { id })).data.find((n) => n.id === note.id)?.content).toBe("The currency is silver coins");
    await api.call("projects.memoryDelete", { id, memoryId: note.id });
    expect((await api.query<Note[]>("projects.memories", { id })).data.some((n) => n.id === note.id)).toBe(false);
  });

  test("Explain answers about a console error without starting a task", async () => {
    if (!up) return;
    const id = bots.highrise!;
    const before = await lastMessageId(api, id);
    const r = await api.call<{ text: string }>("projects.explainError", { id, text: "KeyError: 'coins'" });
    expect(r.error).toBeUndefined();
    expect(r.data.text.length).toBeGreaterThan(0);
    expect(await messagesAfter(api, id, before)).toEqual([]);
  });

  test("try again with another AI asks the same request again", async () => {
    if (!up) return;
    const id = bots.highrise!;
    await runScript(api, id, ["First answer."]);
    const before = await lastMessageId(api, id);
    expect((await api.call("projects.chatRetry", { id })).error).toBeUndefined();
    await kojyIdle(api, id);
    const after = await messagesAfter(api, id, before);
    expect(after[0]?.role).toBe("user");
    expect(after[0]?.content).toContain("First answer.");
    expect(after.some((m) => m.role === "assistant" && m.kind === "text")).toBe(true);
  }, 180_000);

  test("an approved plan becomes the checklist", async () => {
    if (!up) return;
    const id = bots.highrise!;
    const { all } = await runScript(api, id, [["propose_plan", { title: "A shop", steps: ["Add a shop command", "Test it"] }], "Waiting for your approval."]);
    const plan = all.find((m) => m.kind === "plan")!;
    expect(plan).toBeDefined();
    const before = await lastMessageId(api, id);
    expect((await api.call("projects.chatApprovePlan", { id, messageId: plan.id })).error).toBeUndefined();
    await kojyIdle(api, id);
    const todo = (await messagesAfter(api, id, before)).find((m) => m.kind === "todo") as (ChatMessage & { card?: { items?: { step: string; done?: boolean }[] } }) | undefined;
    expect(todo?.card?.items).toEqual([{ step: "Add a shop command", done: false }, { step: "Test it", done: false }]);
  }, 180_000);
});

describe("coverage", () => {
  test("every tool Kojy has is tested here", async () => {
    const { TOOL_SPECS } = await import("../../apps/runner/src/agent/tools.js");
    const missing = TOOL_SPECS.map((t) => t.function.name).filter((n) => !covered.has(n));
    expect(missing).toEqual([]);
  });
});
