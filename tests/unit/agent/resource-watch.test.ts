/** Step 35: the memory watch warns once near the limit and stops a bot over it three samples in a row. */
import { describe, expect, it } from "vitest";
import { ResourceWatch, folderMb } from "../../../apps/runner/src/limits.js";

describe("ResourceWatch", () => {
  it("samples, warns once, stops after three samples over the limit, and starts fresh on a new run", () => {
    const warned: number[] = [], stopped: number[] = [];
    // This test process uses far more than 1 MB: always over.
    const w = new ResourceWatch({ running: () => [{ uuid: "a", pid: process.pid, limitMb: 1 }], warn: (_u, mb) => warned.push(mb), stop: (_u, mb) => stopped.push(mb) });
    w.tick(1000); w.tick(6000);
    expect(warned).toHaveLength(1);
    expect(stopped).toHaveLength(0);
    w.tick(11000);
    expect(stopped).toHaveLength(1);
    expect(w.history("a")).toHaveLength(3);
    expect(w.history("a")[0]!.mb).toBeGreaterThan(10);
    w.reset("a");
    expect(w.history("a")).toEqual([]);
  });
  it("measures a folder", () => {
    expect(folderMb("packages/shared")).toBeGreaterThanOrEqual(0);
  });
});
