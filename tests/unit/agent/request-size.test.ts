/**
 * Step 8: Kojy's first request must not keep growing. A plain "hi" to a
 * realistic bot (its project map, a few notes, a short work log, the tools
 * picked for it) is measured the way the agent builds it. The user test saw
 * about 7,500 tokens; this fails above 6,500. Step 23 brings it under 6,000.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const LIMIT = 6_500;
const root = mkdtempSync(path.join(tmpdir(), "kojy-size-"));
const HIGHRISE = "77777777-7777-4777-8777-777777777771";
const DISCORD = "77777777-7777-4777-8777-777777777772";

let measure: (uuid: string, entrypoint: string, secrets: string[], text: string) => { prompt: number; tools: number; total: number };

beforeAll(async () => {
  process.env.PROJECTS_DIR = path.join(root, "projects");
  vi.resetModules();
  const files = await import("../../../packages/shared/src/projects/files.js");
  const { BOT_TEMPLATES } = await import("../../../packages/shared/src/projects/templates.js");
  const { TOOL_SPECS } = await import("../../../apps/runner/src/agent/tools.js");
  const { MEMORY_TOOL_SPECS, recentWorkPrompt } = await import("../../../apps/runner/src/agent/workLog.js");
  const { estimateTokens } = await import("../../../apps/runner/src/agent/groq.js");
  const { systemPrompt } = await import("../../../apps/runner/src/agent/prompt.js");
  const { toolsForStep } = await import("../../../apps/runner/src/agent/agent.js");
  const { projectMap } = await import("../../../apps/runner/src/agent/projectMap.js");

  // A Highrise bot: the Economy starter.
  const hr = files.ensureProjectDir(HIGHRISE);
  writeFileSync(path.join(hr, "bot.py"), BOT_TEMPLATES.find((t) => t.id === "economy")!.files["bot.py"]!);
  // A Discord bot shaped like a real one: main.py and six cogs.
  const dc = files.ensureProjectDir(DISCORD);
  mkdirSync(path.join(dc, "cogs"), { recursive: true });
  writeFileSync(path.join(dc, "main.py"), [
    "import os, discord", "from discord.ext import commands", "",
    "intents = discord.Intents.default()", "intents.message_content = True",
    "bot = commands.Bot(command_prefix='!', intents=intents)", "",
    "async def setup_hook():", ...["economy", "levels", "tickets", "moderation", "fun", "music"].map((c) => `    await bot.load_extension('cogs.${c}')`),
    "bot.setup_hook = setup_hook", "bot.run(os.environ['DISCORD_TOKEN'])",
  ].join("\n"));
  for (const cog of ["economy", "levels", "tickets", "moderation", "fun", "music"]) {
    const cls = cog[0]!.toUpperCase() + cog.slice(1);
    writeFileSync(path.join(dc, "cogs", `${cog}.py`), [
      "import discord", "from discord import app_commands", "from discord.ext import commands", "",
      `class ${cls}(commands.Cog):`, "    def __init__(self, bot):", "        self.bot = bot", "",
      ...[1, 2, 3, 4].flatMap((i) => [`    @app_commands.command(name='${cog}${i}')`, `    async def ${cog}_${i}(self, interaction: discord.Interaction):`, `        await interaction.response.send_message('${cog} ${i}')`, ""]),
      "async def setup(bot):", `    await bot.add_cog(${cls}(bot))`,
    ].join("\n"));
  }

  const memories = [
    "The owner likes short replies and emoji in the bot's messages.",
    "Coins are saved in data/economy.json; never reset them without asking.",
    "The !daily bonus is 50 coins, once every 24 hours.",
    "Deploys: restart the bot after code changes so it runs the new code.",
  ];
  const now = new Date("2026-12-01T10:00:00Z");
  const log = [
    { status: "done", request: "add a !shop command with three items", summary: "Added !shop and !buy with three items; tested in the room.", files: [{ change: "modified", path: "bot.py" }], updatedAt: now },
    { status: "done", request: "the leaderboard shows the wrong names", summary: "Fixed the name lookup in !top; tested.", files: [{ change: "modified", path: "bot.py" }], updatedAt: now },
    { status: "done", request: "make the welcome message friendlier", summary: "Rewrote the welcome text.", files: [{ change: "modified", path: "bot.py" }], updatedAt: now },
  ];
  const all = [...TOOL_SPECS, ...MEMORY_TOOL_SPECS];

  measure = (uuid, entrypoint, secrets, text) => {
    const system = systemPrompt({ projectName: "Japalo", entrypoint, status: "running", secrets, memories, fileCount: files.listFiles(uuid).length, map: projectMap(uuid) })
      + recentWorkPrompt(log as never, text);
    const kind = entrypoint.startsWith("run:") ? "program" : "highrise";
    const tools = toolsForStep(all, [{ role: "user", content: text }], new Set(), kind);
    const prompt = estimateTokens(system);
    const toolTokens = estimateTokens(JSON.stringify(tools));
    return { prompt, tools: toolTokens, total: prompt + toolTokens + estimateTokens(text) };
  };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the size of Kojy's first request", () => {
  it(`a "hi" to a Highrise bot stays under ${LIMIT} tokens`, () => {
    const r = measure(HIGHRISE, "bot:EconomyBot", ["HIGHRISE_BOT_TOKEN", "HIGHRISE_ROOM_ID"], "hi");
    expect(r.total, JSON.stringify(r)).toBeLessThan(LIMIT);
  });

  it(`a "hi" to a Discord bot stays under ${LIMIT} tokens`, () => {
    const r = measure(DISCORD, "run: python main.py", ["DISCORD_TOKEN"], "hi");
    expect(r.total, JSON.stringify(r)).toBeLessThan(LIMIT);
  });
});
