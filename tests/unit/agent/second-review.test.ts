import { describe, it, expect } from "vitest";
import { changedLines, parseNotes, secondReview, secondReviewNote } from "../../../apps/runner/src/agent/secondReview.js";
import { checklistText } from "../../../apps/runner/src/agent/checklists.js";
import type { ChatOptions, ChatResult } from "../../../apps/runner/src/agent/groq.js";

const reply = (content: string): ChatResult => ({ message: { role: "assistant", content }, model: "g", label: "Gemini g", provider: "gemini", truncated: false, outputLimit: 1500 });

describe("a second AI checks the work", () => {
  it("counts changed lines, not file headers", () => {
    expect(changedLines("--- a/bot.py\n+++ b/bot.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n context")).toBe(2);
  });

  it("reads notes, and NONE as no notes", () => {
    expect(parseNotes("NONE")).toEqual([]);
    expect(parseNotes("None.")).toEqual([]);
    expect(parseNotes("Here:\n- bot.py: !give never checks the amount is positive\n* cogs/mod.py: kick has no permission check\n2. ok")).toEqual([
      "bot.py: !give never checks the amount is positive", "cogs/mod.py: kick has no permission check",
    ]);
  });

  it("asks another provider, with the request, the changes and the checklist", async () => {
    let asked: ChatOptions | undefined;
    const r = await secondReview({
      request: "add a !give command", diff: "+def give(): pass", platform: "discord", answeredBy: "mistral",
      chatFn: async (o) => { asked = o; return reply("- bot.py: give does nothing"); },
    });
    expect(asked?.avoidProviders).toEqual(["mistral"]);
    expect(asked?.maxWaitMs).toBe(0);
    const text = String(asked?.messages[1]?.content);
    expect(text).toContain("add a !give command");
    expect(text).toContain("+def give(): pass");
    expect(text).toContain("custom_id");
    expect(r).toEqual({ label: "Gemini g", notes: ["bot.py: give does nothing"] });
    expect(secondReviewNote(r)).toContain("say in one line why");
  });

  it("has a checklist for every kind of bot", () => {
    for (const p of ["discord", "highrise", "telegram", "other"] as const) expect(checklistText(p)).toContain("help text");
    expect(checklistText("highrise")).toContain("whisper");
  });
});
