/** "Download everything": the newest database copy and each bot's newest copy, as one zip that opens. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", GONE = "33333333-3333-4333-8333-333333333333";
let root: string;
let full: typeof import("../../../apps/api/src/modules/system/fullBackup.js");
let backups: typeof import("../../../packages/shared/src/projects/backups.js");

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), "kojy-full-"));
  vi.stubEnv("BACKUP_DIR", path.join(root, "backups"));
  vi.stubEnv("PROJECTS_DIR", path.join(root, "projects"));
  vi.resetModules();
  full = await import("../../../apps/api/src/modules/system/fullBackup.js");
  backups = await import("../../../packages/shared/src/projects/backups.js");
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const put = (rel: string, data: string | Buffer) => { const f = path.join(root, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, data); return f; };

describe("download everything", () => {
  it("says why when there's no database copy yet", () => {
    expect(full.fullBackupProblem(full.findFullBackup())).toMatch(/no database copy yet/);
  });

  it("holds the newest dump and each bot's newest copy, streamed in pieces", async () => {
    const big = randomBytes(3_000_000);
    put("backups/kojyai-2026-01-01T00-00-00-000Z.dump", "old dump");
    put("backups/kojyai-2026-01-02T00-00-00-000Z.dump", big);
    put("backups/kojyai-2026-01-03T00-00-00-000Z.dump", ""); // one that's being made right now
    put("backups/notes.txt", "not a backup");
    put(`projects/${A}/bot.py`, "print('hi')");
    put(`projects/${A}/data/players.json`, "{\"amy\":5}");
    const big2 = randomBytes(2_500_000);
    put(`projects/${A}/music.bin`, big2);
    put(`projects/${A}/empty.txt`, "");
    const saved = await backups.backupBot(A, "Party Bot", "nightly", Date.UTC(2026, 0, 2));
    put(`backups/bots/2026-01-01/${A}.zip`, "older");
    put(`backups/bots/2026-01-01/${B}.zip`, "only on the first night");
    put(`backups/bots/2026-01-02/${GONE}.zip`, "a deleted bot");
    for (const uuid of [A, B]) utimesSync(path.join(root, `backups/bots/2026-01-01/${uuid}.zip`), 1_767_225_600, 1_767_225_600);

    const found = full.findFullBackup(new Set([A, B]));
    expect(full.fullBackupProblem(found)).toBeNull();
    let done = 0, most = 0;
    const parts: Uint8Array[] = [];
    for await (const p of full.fullBackupZip(found, new Map([[A, "Party Bot 🎉/.."], [B, "B"]]), async () => { done++; })) { parts.push(p); most = Math.max(most, p.length); }
    expect(done).toBe(1);
    expect(most).toBeLessThanOrEqual(256 * 1024);
    const zip = unzipSync(new Uint8Array(Buffer.concat(parts)));
    expect(Object.keys(zip).sort()).toEqual(["READ-ME.txt", "bots/B-22222222.zip", "bots/Party-Bot-11111111.zip", "database/kojyai-2026-01-02T00-00-00-000Z.dump"]);
    expect(Buffer.from(zip["database/kojyai-2026-01-02T00-00-00-000Z.dump"]!).equals(big)).toBe(true);
    expect(strFromU8(zip["READ-ME.txt"]!)).toMatch(/ENCRYPTION_KEY/);

    // The bot's own copy, written piece by piece, opens and has every byte.
    const bot = unzipSync(zip["bots/Party-Bot-11111111.zip"]!);
    expect(strFromU8(bot["bot.py"]!)).toBe("print('hi')");
    expect(strFromU8(bot["data/players.json"]!)).toBe("{\"amy\":5}");
    expect(Buffer.from(bot["music.bin"]!).equals(big2)).toBe(true);
    expect(bot["empty.txt"]!.length).toBe(0);
    expect(saved).toMatchObject({ files: 4, size: zip["bots/Party-Bot-11111111.zip"]!.length });
    expect(backups.listBotBackups(A)[0]).toMatchObject({ files: 4, name: "Party Bot" });
  });
});
