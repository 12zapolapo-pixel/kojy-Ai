import { describe, it, expect } from "vitest";
import { applySavedOrder, defaultJobOrder } from "../../../apps/runner/src/agent/groq.js";

const lanes = [
  { id: "mistral:large", provider: "mistral", model: "mistral-large-latest" },
  { id: "gemini:pro", provider: "gemini", model: "gemini-3.5-pro" },
  { id: "gemini:flash", provider: "gemini", model: "gemini-3.5-flash" },
  { id: "gemini:lite", provider: "gemini", model: "gemini-3.5-flash-lite" },
  { id: "groq:120b", provider: "groq", model: "openai/gpt-oss-120b" },
];
const ids = (l: { id: string }[]) => l.map((x) => x.id);

describe("the right AI for each job", () => {
  it("think keeps the main order", () => {
    expect(ids(defaultJobOrder(lanes, "think"))).toEqual(ids(lanes));
  });
  it("work puts fast models first, keeping the main order among them", () => {
    expect(ids(defaultJobOrder(lanes, "work"))).toEqual(["gemini:flash", "gemini:lite", "groq:120b", "mistral:large", "gemini:pro"]);
  });
  it("quick puts the cheapest first", () => {
    expect(ids(defaultJobOrder(lanes, "quick"))[0]).toBe("gemini:lite");
  });
  it("a saved order comes first; models it doesn't list follow in the main order", () => {
    expect(ids(applySavedOrder(lanes, ["groq:120b", "gemini:pro"]))).toEqual(["groq:120b", "gemini:pro", "mistral:large", "gemini:flash", "gemini:lite"]);
  });
});
