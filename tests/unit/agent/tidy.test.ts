import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, existsSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { tidyLeftovers, diskUse } from "../../../apps/runner/src/tidy.js";

const fakeDb = (uuids: string[]) => ({ select: () => ({ from: async () => uuids.map((uuid) => ({ uuid })) }) }) as never;

describe("tidy disk (step 37)", () => {
  it("removes only day-old package folders of bots that don't exist", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kojy-tidy-"));
    const kept = "11111111-1111-4111-8111-111111111111", gone = "22222222-2222-4222-8222-222222222222", fresh = "33333333-3333-4333-8333-333333333333";
    for (const n of [kept, gone, fresh, "not-a-bot"]) { mkdirSync(path.join(dir, n, "lib"), { recursive: true }); writeFileSync(path.join(dir, n, "lib", "x"), "x".repeat(2 * 1024 * 1024)); }
    const old = (Date.now() - 2 * 86_400_000) / 1000;
    for (const n of [kept, gone, "not-a-bot"]) utimesSync(path.join(dir, n), old, old);
    const r = await tidyLeftovers(fakeDb([kept]), dir);
    expect(r.removed).toBe(1);
    expect(r.freedMb).toBeGreaterThanOrEqual(1);
    expect(existsSync(path.join(dir, gone))).toBe(false);
    expect(existsSync(path.join(dir, kept))).toBe(true);
    expect(existsSync(path.join(dir, fresh))).toBe(true); // could be being made right now
    expect(existsSync(path.join(dir, "not-a-bot"))).toBe(true);
  });

  it("says how full the disk is", async () => {
    const d = await diskUse(os.tmpdir());
    expect(d!.totalGb).toBeGreaterThan(0);
    expect(d!.warn).toBe(d!.usedShare >= 0.8);
  });
});
