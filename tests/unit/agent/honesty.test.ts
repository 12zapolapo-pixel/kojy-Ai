import { describe, expect, it } from "vitest";
import { brokenLines, claimsItWorks, pageClaimGate } from "../../../apps/runner/src/agent/honesty.js";

const broken = [
  "Screenshot of / (desktop)",
  "✓ Title: Videos",
  "✗ <video> \"intro\" failed to load: the format isn't supported. It won't play for the owner.",
  "✗ 2 pieces of text are hard to read (contrast too low), worst: \"x\" 2:1 (p).",
].join("\n");

describe("Kojy can't say it works while its check shows it broken", () => {
  it("finds the ✗ lines that mean broken, not the cosmetic ones", () => {
    expect(brokenLines(broken)).toHaveLength(1);
    expect(brokenLines("✗ 5 pieces of text are smaller than 12px.")).toEqual([]);
  });

  it("knows a claim of success from an honest report", () => {
    expect(claimsItWorks("Fixed! The video is playing now.")).toBe(true);
    expect(claimsItWorks("The videos now work and the page loads correctly.")).toBe(true);
    expect(claimsItWorks("Everything is up and running.")).toBe(true);
    expect(claimsItWorks("The video still doesn't play: YouTube blocks it.")).toBe(false);
    expect(claimsItWorks("It is not working yet.")).toBe(false);
    expect(claimsItWorks("I fixed the header, but the video won't play because the source is blocked.")).toBe(false);
    expect(claimsItWorks("I changed the layout of the page.")).toBe(false);
  });

  it("sends the reply back only when both are true", () => {
    const note = pageClaimGate(broken, "Fixed — the video plays now ✅");
    expect(note).toContain("failed to load");
    expect(note).not.toContain("hard to read");
    expect(pageClaimGate(broken, "The video still fails to load: the server refuses it.")).toBeNull();
    expect(pageClaimGate("✓ All good", "Fixed!")).toBeNull();
    expect(pageClaimGate(null, "Fixed!")).toBeNull();
  });
});
