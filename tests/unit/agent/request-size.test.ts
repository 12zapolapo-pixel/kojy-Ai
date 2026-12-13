/**
 * Step 23: a simple "hi" stays under 6,000 tokens (instructions, a typical
 * project map and notes, the tools for that step, and the message), and the
 * fixed part of the instructions comes first so providers that remember a
 * repeated beginning charge less and answer faster.
 */
import { describe, it, expect } from "vitest";
import { TOOL_SPECS } from "../../../apps/runner/src/agent/tools.js";
import { MEMORY_TOOL_SPECS } from "../../../apps/runner/src/agent/workLog.js";
import { estimateTokens } from "../../../apps/runner/src/agent/groq.js";
import { systemPrompt, SDK_REFERENCE } from "../../../apps/runner/src/agent/prompt.js";
import { toolsForStep } from "../../../apps/runner/src/agent/agent.js";

const MAP = ["bot.py — class Bot(BaseBot): on_start, on_chat, on_user_join, on_tip", "commands.py — handle(cmd, user): !help !daily !balance !give !shop !buy",
  "economy.py — Wallets: load, save, add, take, top", "shop.py — ITEMS, buy(user, item)", "games.py — dice, coinflip, trivia", "storage.py — json load/save with a lock",
  "config.py — PREFIX, DAILY_AMOUNT, ADMINS", "test_economy.py — unit tests for Wallets"].join("\n");
const all = [...TOOL_SPECS, ...MEMORY_TOOL_SPECS];

describe("smaller requests", () => {
  for (const [kind, entrypoint, secret] of [["highrise", "bot:Bot", "HIGHRISE_BOT_TOKEN"], ["program", "run: python main.py", "DISCORD_TOKEN"]] as const) {
    it(`"hi" to a ${kind} bot is under 6,000 tokens`, () => {
      const prompt = systemPrompt({ projectName: "Japalo", entrypoint, status: "running", secrets: [secret], fileCount: 8, map: MAP,
        memories: ["Wallets are saved in data/wallets.json", "The owner prefers short replies", "Admins are listed in config.py"] });
      const message = { role: "user" as const, content: "hi, how are you?" };
      const tools = toolsForStep(all, [message], new Set(), kind);
      const total = estimateTokens(prompt) + estimateTokens(JSON.stringify(tools)) + estimateTokens(JSON.stringify(message));
      expect(total).toBeLessThan(6000);
    });
  }

  it("the fixed instructions come before anything about this bot", () => {
    const a = systemPrompt({ projectName: "A", entrypoint: "bot:Bot", status: "running", secrets: [], memories: [], fileCount: 1 });
    const b = systemPrompt({ projectName: "Another", entrypoint: "bot:Bot", status: "stopped", secrets: ["X"], memories: ["note"], fileCount: 9, map: MAP });
    const project = a.indexOf('Project: "A"');
    expect(a.indexOf(SDK_REFERENCE)).toBeLessThan(project);
    expect(b.startsWith(a.slice(0, project))).toBe(true);
  });
});
