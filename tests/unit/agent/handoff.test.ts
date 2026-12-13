import { describe, it, expect } from "vitest";
import { handoffText, shortLabel } from "../../../apps/runner/src/agent/groq.js";

describe("which AI answered", () => {
  it("drops the key number from a label", () => {
    expect(shortLabel("Gemini gemini-3.5-flash (key 2)")).toBe("Gemini gemini-3.5-flash");
    expect(shortLabel("Mistral mistral-large-latest")).toBe("Mistral mistral-large-latest");
  });

  it("says nothing when no other AI failed", () => {
    expect(handoffText([], "Mistral m")).toBeUndefined();
  });

  it("says which AI failed and which took over", () => {
    expect(handoffText([{ label: "Mistral m", why: "Mistral m is rate limited" }], "Gemini g (key 1)"))
      .toBe("Mistral m is rate limited, Gemini g took over.");
    expect(handoffText([
      { label: "Gemini g (key 1)", why: "Gemini g (key 1) used its free requests for today" },
      { label: "Gemini g (key 2)", why: "Gemini g (key 2) is rate limited" },
    ], "Groq q")).toBe("Gemini g used its free requests for today (and 1 more), Groq q took over.");
  });
});
