/**
 * Step 8: the smaller bugs, each checked through the tool Kojy calls.
 * - lint_code and code_metrics say a file doesn't parse instead of "no problems"
 * - set_entrypoint refuses a class or file that doesn't exist
 * - update_todo says what shape it wants (and reads common variants)
 * - undo_changes counts only the files that really changed
 * - detectEntrypoint suggests "run: python main.py" for a Discord or Telegram bot
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "kojy-small-"));
const uuid = "88888888-8888-4888-8888-888888888888";
const hasRuff = spawnSync(process.env.KOJY_RUFF ?? "ruff", ["--version"]).status === 0;

let tools: typeof import("../../../apps/runner/src/agent/tools.js");
let files: typeof import("../../../packages/shared/src/projects/files.js");
let ctx: import("../../../apps/runner/src/agent/tools.js").ToolContext;
let dir: string;
const saved: string[] = [];

beforeAll(async () => {
  process.env.PROJECTS_DIR = path.join(root, "projects");
  process.env.VENVS_DIR = path.join(root, "venvs");
  process.env.RUNNER_SANDBOX = "off";
  vi.resetModules();
  tools = await import("../../../apps/runner/src/agent/tools.js");
  files = await import("../../../packages/shared/src/projects/files.js");
  dir = files.ensureProjectDir(uuid);
  const db = { update: () => ({ set: (v: { entrypoint?: string }) => ({ where: async () => { if (v.entrypoint) saved.push(v.entrypoint); } }) }) };
  ctx = { db: db as never, supervisor: { ensureVenv: async () => "python3" } as never, project: { id: 1, uuid, orgId: 1, entrypoint: "bot:Bot" } as never, snapshotted: false, changedFiles: new Set() };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (name: string, args: Record<string, unknown>) => tools.runTool(name, args, ctx);
const write = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };

describe("a file that doesn't parse is said first", () => {
  it("code_metrics names the file and line instead of measuring around it", async () => {
    write("bot.py", "def f(:\n    return 1\n");
    write("helpers.py", "def g(x):\n    return x + 1\n");
    const r = await run("code_metrics", {});
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/^bot\.py doesn't parse \(line 1\)/);
    expect(r.summary).toBe("Code metrics: bot.py doesn't parse");
  });

  it.skipIf(!hasRuff)("lint_code says the file doesn't parse instead of \"no problems\"", async () => {
    const r = await run("lint_code", {});
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/^bot\.py doesn't parse \(line 1\)/);
    expect(r.output).not.toMatch(/No .*problems found/);
    expect(r.summary).toBe("Code review: bot.py doesn't parse");
  });

  it("reads every ruff wording for a syntax error", async () => {
    const { ruffSyntaxErrors } = await import("../../../apps/runner/src/agent/opsTools.js");
    expect(ruffSyntaxErrors([
      "bot.py:1:7: invalid-syntax: Expected a parameter",
      "bot.py:1:8: invalid-syntax: Expected `)`",
      "./old.py:4:1: SyntaxError: Unexpected indentation",
      "older.py:2:3: E999 SyntaxError: invalid syntax",
      "fine.py:3:1: F401 `os` imported but unused",
    ].join("\n"))).toEqual([
      { file: "bot.py", line: 1, message: "Expected a parameter" },
      { file: "old.py", line: 4, message: "Unexpected indentation" },
      { file: "older.py", line: 2, message: "invalid syntax" },
    ]);
  });
});

describe("set_entrypoint checks what it points at", () => {
  beforeAll(() => {
    write("bot.py", "from highrise import BaseBot\n\nclass RoomBot(BaseBot):\n    pass\n\nclass Helper:\n    pass\n");
    write("main.py", "print('hi')\n");
  });

  it("refuses a class that isn't in the file, naming the ones that are", async () => {
    const r = await run("set_entrypoint", { entrypoint: "bot:MyBot" });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("bot.py has no class MyBot");
    expect(r.output).toContain("Classes in bot.py: RoomBot(BaseBot), Helper");
    expect(r.output).toContain("Bot classes found: bot:RoomBot");
  });

  it("refuses a file that doesn't exist, for a class or a start command", async () => {
    expect((await run("set_entrypoint", { entrypoint: "game.bot:RoomBot" })).output).toContain("There's no game/bot.py");
    expect((await run("set_entrypoint", { entrypoint: "run: python start.py" })).output).toContain("There's no start.py");
  });

  it("saves a start point that exists", async () => {
    expect((await run("set_entrypoint", { entrypoint: "bot:RoomBot" })).ok).toBe(true);
    expect((await run("set_entrypoint", { entrypoint: "run: python main.py" })).ok).toBe(true);
    // Commands it can't read are the owner's business.
    expect((await run("set_entrypoint", { entrypoint: "run: bash start.sh" })).ok).toBe(true);
    expect(saved).toEqual(["bot:RoomBot", "run: python main.py", "run: bash start.sh"]);
  });
});

describe("update_todo", () => {
  it("says what shape it expects when the list is missing or empty", async () => {
    const r = await run("update_todo", {});
    expect(r.ok).toBe(false);
    expect(r.output).toContain(`[{"step": "Add the !dance command", "done": true}`);
    expect(r.output).toContain("No items were sent.");
    expect(r.output).not.toBe("Give the steps.");
  });

  it("reads the variants models send", () => {
    expect(tools.todoItems('[{"text":"Write it","status":"done"},{"title":"Test it"}]'))
      .toEqual([{ step: "Write it", done: true }, { step: "Test it", done: false }]);
    expect(tools.todoItems("- [x] Write it\n- [ ] Test it")).toEqual([{ step: "Write it", done: true }, { step: "Test it", done: false }]);
    expect(tools.todoItems({ items: ["One"] })).toEqual([{ step: "One", done: false }]);
  });
});

describe("undo_changes counts only real changes", () => {
  it("says 1 file when 1 of 3 changed", async () => {
    write("a.py", "a = 1\n");
    write("b.py", "b = 1\n");
    write("c.py", "c = 1\n");
    const snap = files.snapshotProject(uuid, "Before Kojy's changes");
    ctx.snapshotted = true;
    ctx.snapshotId = snap.id;
    write("b.py", "b = 2\n");
    const r = await run("undo_changes", {});
    expect(r.output).toContain("(1 file changed back)");
    expect(readFileSync(path.join(dir, "b.py"), "utf8")).toBe("b = 1\n");
  });

  it("says nothing needed undoing when nothing differs", async () => {
    ctx.snapshotted = true;
    const r = await run("undo_changes", {});
    expect(r.summary).toBe("Nothing to undo");
  });
});

describe("detectEntrypoint for bots that aren't Highrise classes", () => {
  const other = "99999999-9999-4999-8999-999999999999";
  const at = (rel: string, text: string) => {
    const d = files.ensureProjectDir(other);
    mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    writeFileSync(path.join(d, rel), text);
  };

  it("suggests run: python main.py for a discord.py bot", () => {
    at("main.py", "import os\nimport discord\nfrom discord.ext import commands\nbot = commands.Bot(command_prefix='!', intents=discord.Intents.default())\nbot.run(os.environ['DISCORD_TOKEN'])\n");
    at("cogs/fun.py", "from discord.ext import commands\n");
    expect(files.detectEntrypoint(other)).toBe("run: python main.py");
  });

  it("finds a Telegram bot in another file name", () => {
    rmSync(path.join(files.projectDir(other), "main.py"));
    at("telegram_bot.py", "from telegram.ext import Application\napp = Application.builder().token('x').build()\napp.run_polling()\n");
    expect(files.detectEntrypoint(other)).toBe("run: python telegram_bot.py");
  });

  it("still prefers a Highrise class, and suggests nothing for a plain script", () => {
    at("bot.py", "from highrise import BaseBot\nclass Room(BaseBot):\n    pass\n");
    expect(files.detectEntrypoint(other)).toBe("bot:Room");
    rmSync(files.projectDir(other), { recursive: true, force: true });
    at("tool.py", "print('hello')\n");
    expect(files.detectEntrypoint(other)).toBeNull();
  });
});
