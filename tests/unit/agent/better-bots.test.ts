import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crossFileProblems, definedNames, importProblems } from "../../../apps/runner/src/agent/crossFile.js";
import { helpOnlyCommands, unreadSettings } from "../../../apps/runner/src/agent/halfBuilt.js";

let root: string;
const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "xfile-")); });

describe("check across files after every edit", () => {
  it("finds an import of a function the other file doesn't have", () => {
    put("economy.py", "def get_balance(uid):\n    return 0\n");
    put("bot.py", "from economy import get_balance, get_wallet\nimport discord\nfrom os import path\n");
    expect(importProblems(root, "bot.py")).toEqual([{ file: "bot.py", line: 1, text: "imports get_wallet from economy.py, which has no get_wallet" }]);
  });

  it("finds module.function calls on the bot's own modules", () => {
    put("core/__init__.py", "");
    put("core/db.py", "def load():\n    pass\n");
    put("cogs/games.py", "from core import db\n\nasync def play(i):\n    w = db.get_wallet(i.user.id)\n    db.load()\n");
    expect(importProblems(root, "cogs/games.py")).toEqual([{ file: "cogs/games.py", line: 4, text: "uses db.get_wallet, but core/db.py has no get_wallet" }]);
  });

  it("after a rename, reports the files still importing the old name", () => {
    put("economy.py", "def get_balance_v2(uid):\n    return 0\n");
    put("bot.py", "from economy import get_balance\n");
    expect(crossFileProblems(root, "economy.py").map((p) => p.file)).toEqual(["bot.py"]);
  });

  it("no false alarms: names from try blocks, submodules, relative imports, __getattr__", () => {
    put("pkg/__init__.py", "try:\n    from fast import speed\nexcept ImportError:\n    speed = None\n");
    put("pkg/util.py", "X = 1\n");
    put("pkg/lazy.py", "def __getattr__(name):\n    return name\n");
    put("pkg/mod.py", "from . import util\nfrom .util import X\nfrom pkg import speed, util as u\nfrom pkg.lazy import anything\n");
    expect(importProblems(root, "pkg/mod.py")).toEqual([]);
    expect(definedNames("from x import *\n")).toBeNull();
  });
});

describe("no half-built features", () => {
  const f = (p: string, text: string) => ({ path: p, text });
  it("lists commands the help names but the bot doesn't have", () => {
    const files = [f("bot.py", 'HELP = "Commands: !daily, !balance, !shop, !help"\nif msg == "!daily": pass\n')];
    expect(helpOnlyCommands(files, ["!daily", "!balance", "!help"], null)).toEqual(["shop"]);
    expect(helpOnlyCommands(files, [], null)).toEqual([]);
  });
  it("lists settings in config.py that nothing reads", () => {
    const files = [f("config.py", "PREFIX = '!'\nDAILY_AMOUNT = 100\nSHOP_ITEMS = []\n"), f("bot.py", "from config import PREFIX, DAILY_AMOUNT\n")];
    expect(unreadSettings(files)).toEqual(["SHOP_ITEMS"]);
  });
});
