/**
 * Step 32: the Discord hook (apps/runner/src/kojy_hooks/sitecustomize.py)
 * reports commands used, syncs and servers from inside a real discord.py bot.
 * Needs a python with discord.py (KOJY_TEST_DISCORD_PYTHON or python3); skipped otherwise.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const discordPython = [process.env.KOJY_TEST_DISCORD_PYTHON ?? "", "python3"].filter(Boolean)
  .find((p) => spawnSync(p, ["-c", "import discord"]).status === 0);
const HOOKS = path.resolve("apps/runner/src/kojy_hooks");
const DRIVER = path.resolve("tests/unit/agent/fixtures/discord_hook_driver.py");

/** Runs the driver with fd 3 sent to stdout (and the bot's own stdout dropped). */
function run(on: boolean): Record<string, unknown>[] {
  const r = spawnSync("bash", ["-c", `"${discordPython}" "${DRIVER}" 3>&1 1>/dev/null`], {
    env: { PATH: process.env.PATH, PYTHONPATH: HOOKS, ...(on ? { KOJY_DISCORD_HOOK: "1" } : {}) }, encoding: "utf8", timeout: 60_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe.skipIf(!discordPython)("the Discord hook", () => {
  it("reports each command (slash and prefix, ok or the error), syncs and servers", () => {
    const events = run(true).map(({ a: _ms, ...e }) => e);
    expect(events).toEqual([
      { k: "command", n: "/ping", d: "ok" },
      { k: "command", n: "/boom", d: "ValueError" },
      { k: "command", n: "!hello", d: "ok" },
      { k: "command", n: "!oops", d: "KeyError" },
      { k: "dc_sync", d: "global" },
      { k: "dc_sync", d: "guild:555" },
      { k: "dc_guilds", d: "0" },
    ]);
  }, 60_000);

  it("does nothing unless KojyAI turned it on", () => {
    expect(run(false)).toEqual([]);
  }, 60_000);
});
