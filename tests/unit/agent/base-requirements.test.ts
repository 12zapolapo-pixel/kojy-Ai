/**
 * Each bot gets only the base packages its kind needs: the Highrise SDK (which
 * pins typing_extensions < 4 and broke wavelink in a Discord bot) goes to
 * Highrise bots only. After an install, packages that are installed but fail
 * to import are reported in plain words.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ALWAYS_INSTALLED, HIGHRISE_SDK, baseRequirementsFor, codeImportsHighrise, describeInstallCheck,
  parseBrokenImports, parsePipCheck, venvHasHighriseSdk,
} from "../../../apps/runner/src/baseRequirements.js";

const root = mkdtempSync(path.join(tmpdir(), "kojy-base-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function bot(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

describe("base packages per kind of bot", () => {
  const discord = bot("discord", {
    "main.py": "import discord\nfrom discord.ext import commands\n",
    "cogs/music.py": "import wavelink\n",
    // A copy of the SDK inside the bot's own venv folder isn't the bot's code.
    "venv/lib/python3.11/site-packages/x.py": "from highrise import BaseBot\n",
  });
  const highrise = bot("highrise", { "bot.py": "from highrise import BaseBot\n\nclass Bot(BaseBot):\n    pass\n" });
  const runHighrise = bot("run-highrise", { "main.py": "import asyncio, highrise\n" });

  it("a run: Discord bot doesn't get the Highrise SDK", () => {
    expect(baseRequirementsFor(discord, "run: python main.py")).toEqual([...ALWAYS_INSTALLED]);
    expect(codeImportsHighrise(discord)).toBe(false);
  });

  it("a Highrise bot (module:Class) gets exactly what it got before", () => {
    expect(baseRequirementsFor(highrise, "bot:Bot")).toEqual([HIGHRISE_SDK, "setuptools<82"]);
  });

  it("a run: program that imports highrise still gets it", () => {
    expect(codeImportsHighrise(runHighrise)).toBe(true);
    expect(baseRequirementsFor(runHighrise, "run: python main.py")).toContain(HIGHRISE_SDK);
  });

  it("a bot with no entrypoint yet gets the SDK only if its code imports highrise", () => {
    expect(baseRequirementsFor(highrise, null)).toContain(HIGHRISE_SDK);
    expect(baseRequirementsFor(discord, "")).not.toContain(HIGHRISE_SDK);
  });

  it("finds the SDK in an old venv", () => {
    const venv = path.join(root, "venv-old");
    mkdirSync(path.join(venv, "lib", "python3.11", "site-packages", "highrise"), { recursive: true });
    expect(venvHasHighriseSdk(venv)).toBe(true);
    expect(venvHasHighriseSdk(path.join(root, "nope"))).toBe(false);
  });
});

describe("the post-install check", () => {
  it("reads pip check's conflicts", () => {
    expect(parsePipCheck(0, "No broken requirements found.\n")).toEqual([]);
    const out = "highrise-bot-sdk 25.1.0 has requirement typing-extensions<4, but you have typing-extensions 4.12.2.\n";
    expect(parsePipCheck(1, out)).toEqual(["highrise-bot-sdk 25.1.0 has requirement typing-extensions<4, but you have typing-extensions 4.12.2."]);
  });

  it("explains a package that can't load", () => {
    const broken = parseBrokenImports("BROKEN wavelink|cogs/music.py:1|ImportError: cannot import name 'deprecated' from 'typing_extensions'\nnoise\n");
    expect(broken).toEqual([{ module: "wavelink", where: "cogs/music.py:1", error: "ImportError: cannot import name 'deprecated' from 'typing_extensions'" }]);
    const [line] = describeInstallCheck({ checkedAt: 0, conflicts: [], broken });
    expect(line).toContain("wavelink is installed but can't load");
    expect(line).toContain("old typing_extensions");
    expect(line).toContain("cogs/music.py:1");
  });

  const python = ["python3", "/usr/bin/python3"].find((p) => spawnSync(p, ["--version"]).status === 0);
  it.runIf(python)("codecheck.py --load imports each package for real and reports the broken one", () => {
    const site = path.join(root, "site");
    mkdirSync(path.join(site, "brokenpkg"), { recursive: true });
    mkdirSync(path.join(site, "goodpkg"), { recursive: true });
    writeFileSync(path.join(site, "brokenpkg", "__init__.py"), "raise ImportError(\"cannot import name 'deprecated' from 'typing_extensions'\")\n");
    writeFileSync(path.join(site, "goodpkg", "__init__.py"), "VALUE = 1\n");
    const dir = bot("loads", { "main.py": "import json\nimport goodpkg\nimport brokenpkg\nimport missingpkg\n" });
    const script = path.resolve("apps/runner/src/codecheck.py");
    const r = spawnSync(python!, [script, "--load"], { cwd: dir, env: { ...process.env, PYTHONPATH: site }, encoding: "utf8" });
    expect(r.stdout).toContain("BROKEN brokenpkg|main.py:3|ImportError: cannot import name 'deprecated' from 'typing_extensions'");
    expect(r.stdout).toContain("MISSING missingpkg|main.py:4");
    expect(r.stdout).not.toContain("goodpkg");
    // Without --load nothing is imported.
    const plain = spawnSync(python!, [script], { cwd: dir, env: { ...process.env, PYTHONPATH: site }, encoding: "utf8" });
    expect(plain.stdout).not.toContain("BROKEN");
  });
});
