/**
 * Kojy's browser (full Chromium, ~550 MB) only starts when the server has
 * memory to spare, so a screenshot can never push the bots out of memory.
 */
import { describe, expect, it } from "vitest";
import { availableMemoryMb, memoryProblem } from "../../../apps/runner/src/agent/browser.js";

const meminfo = (availableKb: number) =>
  `MemTotal:        3906560 kB\nMemFree:          124000 kB\nMemAvailable:    ${availableKb} kB\nBuffers:            1000 kB\n`;

describe("the browser's memory check", () => {
  it("reads MemAvailable, not just free memory", () => {
    expect(availableMemoryMb(meminfo(2_789_376))).toBe(2724);
  });

  it("falls back to free memory when MemAvailable is missing", () => {
    expect(availableMemoryMb("MemTotal: 1000 kB\n")).toBeGreaterThan(0);
  });

  it("lets the browser start with enough memory", () => {
    expect(memoryProblem(2724, 700)).toBeNull();
    expect(memoryProblem(700, 700)).toBeNull();
  });

  it("refuses with a plain reason when memory is low", () => {
    const why = memoryProblem(450, 700);
    expect(why).toMatch(/450 MB free/);
    expect(why).toMatch(/about 700 MB/);
  });
});
