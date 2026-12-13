import { describe, expect, it } from "vitest";
import { addedTokens, findTokens, tokenRefusal } from "../../packages/shared/src/projects/importFixes.js";
import { friendlyMessage, teamRoleProblem } from "../../apps/api/src/trpc.js";
import { activityWords, deviceName } from "../../apps/api/src/modules/auth/router.js";
import { checkRunningBots, countKojyMessage } from "../../apps/api/src/modules/projects/fairUse.js";

// A made-up token, built from pieces so it isn't a token-shaped string in the source.
const DISCORD = ["MTA0NTY3ODkwMTIzNDU2Nzg5MA", "GabcDE", "abcdefghijklmnopqrstuvwxyz0123"].join(".");

describe("tokens in code (step 41)", () => {
  it("finds the new kinds", () => {
    expect(findTokens("a.py", 'K = "AKIAABCDEFGHIJKLMNOP"')[0]?.name).toBe("AWS_ACCESS_KEY_ID");
    expect(findTokens("a.py", `G = "AIza${"x".repeat(35)}"`)[0]?.name).toBe("GOOGLE_API_KEY");
  });

  it("only refuses a write that adds a token", () => {
    const withToken = `TOKEN = "${DISCORD}"\n`;
    expect(addedTokens("bot.py", "", withToken)).toHaveLength(1);
    // Already there (the owner's own line), moved down a line: not new.
    expect(addedTokens("bot.py", withToken, `# hi\n${withToken}`)).toHaveLength(0);
    expect(addedTokens(".env", "", withToken)).toHaveLength(0);
    expect(addedTokens("bot.py", "", 'TOKEN = os.environ["DISCORD_TOKEN"]')).toHaveLength(0);
    expect(tokenRefusal(addedTokens("bot.py", "", withToken))).toMatch(/os\.environ\["TOKEN"\].*request_secrets/);
  });
});

describe("errors in plain words (step 41)", () => {
  it("hides unexpected failures and explains input mistakes", () => {
    const db = { code: "INTERNAL_SERVER_ERROR", message: 'duplicate key value violates unique constraint "x"', cause: new Error('duplicate key value violates unique constraint "x"') };
    expect(friendlyMessage(db)).toMatch(/Something went wrong on our side/);
    expect(friendlyMessage({ code: "BAD_REQUEST", message: "Use a GitHub address." })).toBe("Use a GitHub address.");
    const zod = Object.assign(new Error("[...]"), { name: "ZodError", issues: [{ path: ["email"], message: "Invalid email" }] });
    expect(friendlyMessage({ code: "BAD_REQUEST", message: "[{...}]", cause: zod })).toBe("Check email: Invalid email");
  });
});

describe("team roles (step 40)", () => {
  it("viewers change nothing; editors can't delete or manage", () => {
    expect(teamRoleProblem({ role: "viewer" }, "bots:update")).toMatch(/viewer/);
    expect(teamRoleProblem({ role: "editor" }, "bots:update")).toBeNull();
    expect(teamRoleProblem({ role: "editor" }, "bots:delete")).toMatch(/owner/);
    expect(teamRoleProblem({ role: "owner" }, "bots:delete")).toBeNull();
    expect(teamRoleProblem(null, "bots:delete")).toBeNull();
  });
});

describe("devices and activity (step 41)", () => {
  it("names devices and actions in words", () => {
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iPhone/iPad");
    expect(deviceName(null)).toBe("Unknown device");
    expect(activityWords("auth.login")).toBe("Signed in");
    expect(activityWords("team.projects.saveFile")).toBe("Projects: save file");
  });
});

describe("fair use (step 41)", () => {
  it("limits running bots for people, not for admins", () => {
    expect(() => checkRunningBots({ role: "user" }, 10)).toThrow(/Stop one/);
    expect(() => checkRunningBots({ role: "user" }, 9)).not.toThrow();
    expect(() => checkRunningBots({ role: "superadmin" }, 50)).not.toThrow();
  });

  it("never blocks admins' messages", async () => {
    await expect(countKojyMessage({ id: 1, role: "admin" })).resolves.toBeUndefined();
  });
});
