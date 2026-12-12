/**
 * check_code's sure bugs: of mypy's findings, only those that fail every time
 * the line runs and are about the bot's own code (Crii's /coinflip calling
 * core.db.get_wallet, which doesn't exist). Library findings and hints stay
 * in type_check.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { importedOwnModule, mypyArgs, projectNames, sourceReader, sureBugsFromMypy } from "../../../apps/runner/src/agent/sureBugs.js";

const root = mkdtempSync(path.join(tmpdir(), "kojy-sure-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

const crii = project("crii", {
  "main.py": "import discord\n",
  "core/__init__.py": "",
  "core/db.py": "def get_user(uid: int) -> dict:\n    return {}\n\ndef add_xp(uid: int, amount: int) -> None:\n    pass\n",
  "cogs/__init__.py": "",
  "cogs/games.py": [
    "import random",
    "from core import db",
    "",
    "async def coinflip(uid: int) -> None:",
    "    wallet = db.get_wallet(uid)",
    "    db.update_wallet(uid, 5)",
    "    db.add_xp(uid)",
    "    print(random.choice([1, 2]), wallet)",
    "",
  ].join("\n"),
});

describe("which mypy findings are sure bugs", () => {
  const names = projectNames(crii);

  it("knows the bot's own modules, functions and classes", () => {
    expect([...names.modules].sort()).toEqual(["cogs", "core", "main"]);
    expect(names.functions.has("get_user")).toBe(true);
    expect(names.functions.has("coinflip")).toBe(true);
  });

  it("finds what a name is bound to by an import of the bot's own module", () => {
    const src = "from core import db\nimport core.helpers as h\nimport discord\nfrom . import util as u\n";
    expect(importedOwnModule(src, "db", names)).toBe("core.db");
    expect(importedOwnModule(src, "h", names)).toBe("core.helpers");
    expect(importedOwnModule(src, "discord", names)).toBeNull();
    expect(importedOwnModule(src, "u", names)).toBe(".util");
  });

  it("keeps the missing function on the bot's own module, in both of mypy's wordings", () => {
    const out = [
      'cogs/games.py:5: error: Module has no attribute "get_wallet"  [attr-defined]',
      'cogs/games.py:6: error: Module "core.db" has no attribute "update_wallet"  [attr-defined]',
    ].join("\n");
    const bugs = sureBugsFromMypy(out, names, sourceReader(crii));
    expect(bugs).toEqual([
      { where: "cogs/games.py:5", text: "core.db has no get_wallet: calling it fails every time this line runs" },
      { where: "cogs/games.py:6", text: "core.db has no update_wallet: calling or importing it fails every time this line runs" },
    ]);
  });

  it("leaves out library findings, hints and None warnings", () => {
    const out = [
      'cogs/tickets.py:99: error: Unexpected keyword argument "name" for "__init_subclass__" of "object"  [call-arg]',
      'cogs/games.py:8: error: Module "random" has no attribute "choise"  [attr-defined]',
      'cogs/games.py:5: error: Item "None" of "Optional[Member]" has no attribute "id"  [union-attr]',
      'cogs/games.py:4: error: Function is missing a return type annotation  [no-untyped-def]',
      'cogs/games.py:7: error: Too few arguments for "send" of "Messageable"  [call-arg]',
    ].join("\n");
    expect(sureBugsFromMypy(out, names, sourceReader(crii))).toEqual([]);
  });

  it("keeps wrong argument counts on the bot's own functions and undefined names", () => {
    const out = [
      'cogs/games.py:7: error: Missing positional argument "amount" in call to "add_xp"  [call-arg]',
      'cogs/games.py:9: error: Name "walet" is not defined  [name-defined]',
    ].join("\n");
    expect(sureBugsFromMypy(out, names, sourceReader(crii)).map((b) => b.where)).toEqual(["cogs/games.py:7", "cogs/games.py:9"]);
  });

  it("never reads outside the bot's folder", () => {
    expect(sourceReader(crii)("../../etc/passwd")).toBe("");
  });

  const mypy = spawnSync("mypy", ["--version"]).status === 0;
  const python = ["python3", "/usr/bin/python3"].find((p) => spawnSync(p, ["--version"]).status === 0);
  it.runIf(mypy && python)("with real mypy: reports Crii's missing wallet functions and the bad call, nothing about random", () => {
    const cache = path.join(root, "mypycache");
    const r = spawnSync("mypy", mypyArgs(python!, cache), { cwd: crii, encoding: "utf8" });
    const bugs = sureBugsFromMypy(r.stdout, names, sourceReader(crii));
    const text = bugs.map((b) => `${b.where} ${b.text}`).join("\n");
    expect(text).toContain("cogs/games.py:5 core.db has no get_wallet");
    expect(text).toContain("cogs/games.py:6 core.db has no update_wallet");
    expect(text).toContain("cogs/games.py:7");
    expect(text).not.toContain("random");
  }, 120_000);
});
