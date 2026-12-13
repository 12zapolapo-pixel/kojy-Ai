/**
 * Step 8: starter bots split long messages so no piece is too long for
 * Highrise, even one long line without line breaks.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { BOT_TEMPLATES } from "../../../packages/shared/src/projects/templates.js";

const common = readFileSync("packages/shared/templates/_common.py", "utf8");

function chunks(text: string, size = 240): string[] {
  const script = `${common}\nimport json, sys\nprint(json.dumps(chunks(sys.argv[1], int(sys.argv[2]))))`;
  return JSON.parse(execFileSync("python3", ["-c", script, text, String(size)], { encoding: "utf8" }));
}

describe("chunks() in the starter bots", () => {
  it("cuts one long line at spaces, never over the size", () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
    const out = chunks(words, 240);
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out) {
      expect(piece.length).toBeLessThanOrEqual(240);
      expect(piece.startsWith(" ") || piece.endsWith(" ")).toBe(false);
    }
    // Nothing lost, no word cut in half.
    expect(out.join(" ")).toBe(words);
  });

  it("cuts a single word longer than the size mid-word", () => {
    const out = chunks("x".repeat(500), 240);
    expect(out.map((p) => p.length)).toEqual([240, 240, 20]);
  });

  it("still packs short lines together and keeps short text whole", () => {
    expect(chunks("hi\nthere", 240)).toEqual(["hi\nthere"]);
    expect(chunks("aaaa\nbbbb\ncccc", 9)).toEqual(["aaaa\nbbbb", "cccc"]);
    expect(chunks("", 240)).toEqual([]);
  });

  it("every starter bot carries the new version", () => {
    expect(BOT_TEMPLATES).toHaveLength(28);
    for (const t of BOT_TEMPLATES.filter((x) => x.platform === "highrise")) expect(t.files["bot.py"]).toContain('cut = part.rfind(" ", 0, size + 1)');
  });
});
