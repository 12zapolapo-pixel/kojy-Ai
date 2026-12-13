import { describe, expect, it } from "vitest";
import { BOT_TEMPLATES } from "../../../packages/shared/src/projects/templates.js";
import { starterCommands } from "../../../packages/shared/src/projects/starterCommands.js";

const of = (id: string) => starterCommands(BOT_TEMPLATES.find((t) => t.id === id)!);

describe("the starter gallery's commands (step 38)", () => {
  it("reads each starter's commands from its code", () => {
    expect(of("economy")).toEqual(expect.arrayContaining(["!balance", "!daily", "!give", "!top"]));
    expect(of("discord-music")).toEqual(expect.arrayContaining(["/join", "/leave", "/play", "/np", "/queue", "/skip"]));
    expect(of("telegram-group")).toEqual(expect.arrayContaining(["/start", "/rules", "/warn"]));
    expect(of("node-discordjs")).toEqual(expect.arrayContaining(["/ping", "/roll"]));
  });

  it("every starter shows at least one command", () => {
    for (const t of BOT_TEMPLATES) expect(starterCommands(t).length, t.id).toBeGreaterThan(0);
  });
});
