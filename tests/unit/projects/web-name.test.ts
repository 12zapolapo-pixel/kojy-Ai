import { describe, expect, it } from "vitest";
import { botWebPath, webNameOf, webNameProblem, WEB_NAME_RE } from "@kojyai/shared/projects";

describe("custom web address names", () => {
  it("accepts plain lowercase names with single dashes", () => {
    for (const ok of ["amazon-world", "abc", "my-site-2", "a".repeat(40)]) expect(webNameProblem(ok)).toBeNull();
  });

  it("refuses bad shapes", () => {
    for (const bad of ["ab", "a".repeat(41), "-abc", "abc-", "ab--cd", "Abc", "a_b", "a.b", "a/b", "../x", "", "ab cd"]) {
      expect(webNameProblem(bad), bad).not.toBeNull();
      expect(WEB_NAME_RE.test(bad), bad).toBe(false);
    }
  });

  it("refuses names that look like a bot id or like KojyAI's own pages", () => {
    expect(webNameProblem("8fc95237-25ff-496b-928b-0ff73b02ec5d")).toMatch(/bot id/);
    for (const bad of ["kojy", "kojyai-login", "my-kojy-site", "admin-panel", "signin", "verify-account", "support"]) expect(webNameProblem(bad), bad).toMatch(/kept for KojyAI/);
  });

  it("suggests a name from the bot's name", () => {
    expect(webNameOf("Amazon world")).toBe("amazon-world");
    expect(webNameOf("  Café — Bot!! ")).toBe("cafe-bot");
    expect(webNameOf("X")).toBe("x-site");
    expect(webNameOf("!!!")).toBe("bot-site");
    expect(webNameOf("a".repeat(39) + " b").length).toBeLessThanOrEqual(40);
    expect(webNameProblem(webNameOf("a".repeat(39) + " b"))).toBeNull();
  });

  it("uses the name in the path when there is one", () => {
    expect(botWebPath("8fc95237-25ff-496b-928b-0ff73b02ec5d")).toBe("/b/8fc95237-25ff-496b-928b-0ff73b02ec5d/");
    expect(botWebPath("8fc95237-25ff-496b-928b-0ff73b02ec5d", "amazon-world")).toBe("/b/amazon-world/");
    expect(botWebPath("8fc95237-25ff-496b-928b-0ff73b02ec5d", null)).toBe("/b/8fc95237-25ff-496b-928b-0ff73b02ec5d/");
  });
});
