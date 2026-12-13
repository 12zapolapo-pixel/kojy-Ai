import { describe, expect, it, vi } from "vitest";
import { findTokens, moveTokenOut, replitFixes } from "../../../packages/shared/src/projects/importFixes.js";
import { watchOnce } from "../../../apps/runner/src/gitWatch.js";

const KEEP_ALIVE = `from flask import Flask\nfrom threading import Thread\napp = Flask('')\n@app.route('/')\ndef home():\n    return "alive"\ndef keep_alive():\n    Thread(target=lambda: app.run(host='0.0.0.0', port=8080)).start()\n`;
const MAIN = `import os\nimport discord\nfrom keep_alive import keep_alive\nfrom replit import db\n\nclient = discord.Client(intents=discord.Intents.default())\ndb["count"] = db.get("count", 0) + 1\nkeep_alive()\nclient.run(os.environ["TOKEN"])\n`;

describe("Replit imports (step 27)", () => {
  it("removes keep_alive, swaps Replit's database and reads the run line", () => {
    const f = replitFixes({ ".replit": 'run = "python3 main.py"\n', "main.py": MAIN, "keep_alive.py": KEEP_ALIVE, "requirements.txt": "discord.py\nreplit\nflask\n" });
    expect(f.changes["keep_alive.py"]).toBeNull();
    expect(f.changes["main.py"]).not.toMatch(/keep_alive/);
    expect(f.changes["main.py"]).toContain("from replit_db import db");
    expect(f.changes["replit_db.py"]).toContain("class _DB(dict)");
    expect(f.changes["requirements.txt"]).toBe("discord.py\n");
    expect(f.entrypoint).toBe("run: python main.py");
    expect(f.notes[0]).toMatch(/Replit/);
  });

  it("leaves a real web server and other bots alone", () => {
    const web = { "main.py": "from server import keep_alive\nkeep_alive()\n", "server.py": "def keep_alive():\n    print('hi')\n" };
    expect(replitFixes(web).changes).toEqual({});
    expect(replitFixes({ "bot.py": "import os\nprint(1)\n" })).toEqual({ changes: {}, entrypoint: null, notes: [] });
  });

  it("makes requirements.txt from a Poetry list", () => {
    const f = replitFixes({ ".replit": 'run = "python main.py"', "main.py": "import discord\n", "pyproject.toml": '[tool.poetry.dependencies]\npython = "^3.10"\nreplit = "^3.2"\n"discord.py" = "^2.3.2"\naiohttp = "*"\n\n[build-system]\n' });
    expect(f.changes["requirements.txt"]).toBe("discord.py>=2.3,<3\naiohttp\n");
    const g = replitFixes({ "main.py": "import x\n", "pyproject.toml": '[tool.poetry.dependencies]\npython = "^3.10"\nrequests = "^2.31"\n' });
    expect(g.changes["requirements.txt"]).toBe("requests>=2.31,<3\n");
  });
});

describe("Move to Secrets (step 27)", () => {
  const token = `MTA${"x".repeat(21)}.Gabcde.${"y".repeat(30)}`;
  it("finds a token and names the secret after its variable", () => {
    const t = findTokens("bot.py", `import discord\nBOT_TOKEN = "${token}"\n`);
    expect(t).toEqual([{ file: "bot.py", line: 2, label: "a Discord bot token", name: "BOT_TOKEN", preview: "MTAx…yyy" }]);
    expect(JSON.stringify(t)).not.toContain(token);
  });
  it("swaps it for os.environ and adds import os", () => {
    const moved = moveTokenOut(`"""My bot."""\nimport discord\nclient.run("${token}")\n`, 3, "DISCORD_TOKEN")!;
    expect(moved.value).toBe(token);
    expect(moved.text).toBe(`"""My bot."""\nimport os\nimport discord\nclient.run(os.environ["DISCORD_TOKEN"])\n`);
    expect(moveTokenOut("import os\nx = 1\n", 2, "X")).toBeNull();
  });
});

describe("Watch this branch (step 27)", () => {
  const redis = () => { const m = new Map<string, string>([["u", "{}"]]); return { hgetall: vi.fn(), hget: vi.fn(async (_k: string, f: string) => m.get(f) ?? null), hset: vi.fn(async (_k: string, f: string, v: string) => { m.set(f, v); return 1; }) }; };
  const A = "a".repeat(40), B = "b".repeat(40);
  it("keeps new code when the card is no worse", async () => {
    const git = { watchStep: vi.fn(async () => ({ before: A, after: B, remote: B, message: "Pulled." })), resetTo: vi.fn() };
    const w = await watchOnce({ redis: redis() as never, git: git as never, check: async () => ({ ok: true, reds: 0, before: 0 }) }, "u", { branch: "main", since: 1 });
    expect(git.resetTo).not.toHaveBeenCalled();
    expect(w.last).toMatch(/^Took bbbbbbb: report card green/);
  });
  it("goes back and skips the commit when the card gets worse", async () => {
    const git = { watchStep: vi.fn(async () => ({ before: A, after: B, remote: B, message: "Pulled." })), resetTo: vi.fn(async () => undefined) };
    const w = await watchOnce({ redis: redis() as never, git: git as never, check: async () => ({ ok: false, reds: 2, before: 0 }) }, "u", { branch: "main", since: 1 });
    expect(git.resetTo).toHaveBeenCalledWith("u", A);
    expect(w.skip).toBe(B);
    expect(w.last).toMatch(/went from 0 to 2/);
  });
});
