import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { minerSignal, scanForAbuse } from "../../apps/runner/src/abuse.js";

describe("miner detection before a bot starts (security S4)", () => {
  it("spots mining pools, miner programs and their flags", () => {
    expect(minerSignal('POOL = "stratum+tcp://pool.example.com:3333"')).toMatch(/stratum/);
    expect(minerSignal("subprocess.run(['./xmrig', '-o', host])")).toMatch(/XMRig/);
    expect(minerSignal("args = '--donate-level 1 --threads 4'")).toMatch(/miner settings/);
    expect(minerSignal("url = 'gulf.moneroocean.stream:10128'")).toMatch(/pool/);
  });

  it("leaves ordinary bots alone", () => {
    for (const code of [
      "import discord\nclient = discord.Client(intents=discord.Intents.default())",
      "# mining game: !mine gives coins\nasync def mine(ctx): await ctx.send('You mined 3 gold')",
      "from highrise import BaseBot\nclass Bot(BaseBot): pass",
      "requests.get('https://api.coingecko.com/api/v3/simple/price?ids=monero')",
    ]) expect(minerSignal(code), code).toBeNull();
  });

  it("scans a bot's folder, skipping its virtualenv and big files", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "abuse-"));
    try {
      writeFileSync(path.join(dir, "bot.py"), "print('hi')\n");
      mkdirSync(path.join(dir, "cfg"));
      writeFileSync(path.join(dir, "cfg", "config.json"), '{"url": "stratum+ssl://x:443"}');
      mkdirSync(path.join(dir, ".venv"));
      writeFileSync(path.join(dir, ".venv", "x.py"), "xmrig");
      expect(scanForAbuse(dir)).toEqual([{ file: "cfg/config.json", what: "a mining pool address (stratum)" }]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
