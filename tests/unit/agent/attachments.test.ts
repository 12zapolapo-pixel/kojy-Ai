import { describe, it, expect } from "vitest";
import { canSee, messageTokens, prepareMessages, withoutImages, type ChatMessage } from "../../../apps/runner/src/agent/groq.js";

const img = `data:image/png;base64,${"A".repeat(400_000)}`;
const msgs: ChatMessage[] = [{ role: "user", content: "why does this fail?", images: [img] }];

describe("screenshots in the chat", () => {
  it("knows which models can see", () => {
    for (const m of ["gemini-3.5-flash", "gpt-4o-mini", "pixtral-large-latest", "mistral-medium-latest", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen2.5-vl-72b"]) expect(canSee(m)).toBe(true);
    for (const m of ["openai/gpt-oss-120b", "mistral-large-latest", "codestral-latest", "fake-model"]) expect(canSee(m)).toBe(false);
  });

  it("counts an image as about 1,200 tokens, not its base64 text", () => {
    expect(messageTokens(msgs)).toBeLessThan(1400);
  });

  it("sends images as content parts (Mistral: the URL as a string)", () => {
    const [g] = prepareMessages("gemini", msgs);
    expect(g!.content).toEqual([{ type: "text", text: "why does this fail?" }, { type: "image_url", image_url: { url: img } }]);
    expect("images" in g!).toBe(false);
    const [m] = prepareMessages("mistral", msgs);
    expect((m!.content as unknown as { image_url: unknown }[])[1]!.image_url).toBe(img);
  });

  it("with no AI that can see, the image becomes a note to tell the owner", () => {
    const [m] = withoutImages(msgs);
    expect(m!.images).toBeUndefined();
    expect(m!.content).toContain("none of the AIs set up can see images");
  });
});
