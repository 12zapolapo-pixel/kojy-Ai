import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { zipSync, strToU8 } from "fflate";

process.env.PROJECTS_DIR = mkdtempSync(path.join(tmpdir(), "kojy-projects-"));
const files = await import("../../../packages/shared/src/projects/files.js");
const uuid = "00000000-0000-4000-8000-000000000001";

describe("project files", () => {
  it("rejects paths that leave the project", () => {
    for (const bad of ["../x", "/etc/passwd", "a/../../x", "..", ""]) {
      expect(() => files.resolveInside(uuid, bad)).toThrow(files.ProjectFileError);
    }
    expect(files.cleanRelPath("./a\\b.py")).toBe("a/b.py");
  });

  it("refuses to follow a symlink out of the project", () => {
    const dir = files.ensureProjectDir(uuid);
    symlinkSync("/etc", path.join(dir, "escape"));
    expect(() => files.readProjectFile(uuid, "escape/hostname")).toThrow(files.ProjectFileError);
    expect(files.listFiles(uuid).some((f) => f.path.startsWith("escape"))).toBe(false);
  });

  it("strips one top folder, skips junk and keeps the bot's existing data", async () => {
    const dir = files.ensureProjectDir(uuid);
    mkdirSync(path.join(dir, "data"), { recursive: true });
    writeFileSync(path.join(dir, "data", "bot.db"), "LIVE");
    const zip = zipSync({
      "japalo/main.py": strToU8("print(1)"),
      "japalo/highrise_bot/bot.py": strToU8("from highrise import BaseBot\nclass HighriseRoomBot(\n    BaseBot,\n    Mixin,\n):\n    pass\n"),
      "japalo/data/bot.db": strToU8("OLD"),
      "japalo/__pycache__/x.pyc": strToU8("x"),
      "japalo/.git/config": strToU8("x"),
    });
    const res = await files.extractZip(uuid, zip);
    expect(res.written).toBe(2);
    expect(res.keptData).toEqual(["data/bot.db"]);
    expect(readFileSync(path.join(dir, "data", "bot.db"), "utf8")).toBe("LIVE");
    expect(existsSync(path.join(dir, "__pycache__"))).toBe(false);
    expect(files.detectEntrypoint(uuid)).toBe("highrise_bot.bot:HighriseRoomBot");
  });

  it("unpacks a big zip from disk, streaming, with the same rules", async () => {
    const BIG = "00000000-0000-4000-8000-000000000002";
    const dir = files.ensureProjectDir(BIG);
    mkdirSync(path.join(dir, "data"), { recursive: true });
    writeFileSync(path.join(dir, "data", "bot.db"), "LIVE");
    // 24 MB that doesn't compress (a model or media file) + code + junk + an empty file.
    const blob = randomBytes(24 * 1024 * 1024);
    const zip = zipSync({
      "mybot/main.py": strToU8("print('hi')\n"),
      "mybot/models/weights.bin": [blob, { level: 0 }],
      "mybot/empty.txt": new Uint8Array(0),
      "mybot/data/bot.db": strToU8("OLD"),
      "mybot/node_modules/x/index.js": strToU8("x"),
      "mybot/.npm/_cacache/x": strToU8("x"),
    });
    const file = path.join(mkdtempSync(path.join(tmpdir(), "kojy-zip-")), "up.zip");
    writeFileSync(file, zip);
    const res = await files.extractZipFile(BIG, file);
    expect(res).toMatchObject({ written: 3, keptData: ["data/bot.db"], skipped: 2 });
    expect(readFileSync(path.join(dir, "main.py"), "utf8")).toBe("print('hi')\n");
    expect(readFileSync(path.join(dir, "empty.txt")).length).toBe(0);
    expect(createHash("sha256").update(readFileSync(path.join(dir, "models/weights.bin"))).digest("hex"))
      .toBe(createHash("sha256").update(blob).digest("hex"));
    expect(readFileSync(path.join(dir, "data", "bot.db"), "utf8")).toBe("LIVE");
  });

  it("refuses a file that isn't a zip, and an empty zip, without writing anything", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "kojy-zip-"));
    writeFileSync(path.join(tmp, "a.zip"), "this is not a zip at all, just text");
    await expect(files.extractZipFile(uuid, path.join(tmp, "a.zip"))).rejects.toThrow(files.ProjectFileError);
    writeFileSync(path.join(tmp, "b.zip"), zipSync({}));
    await expect(files.extractZipFile(uuid, path.join(tmp, "b.zip"))).rejects.toThrow(/empty/);
  });

  it("a restore never deletes files too big for the undo copy", () => {
    const SNAP = "00000000-0000-4000-8000-000000000003";
    const dir = files.ensureProjectDir(SNAP);
    writeFileSync(path.join(dir, "bot.py"), "v1");
    writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(6 * 1024 * 1024, 1)); // over 5 MB: not in the snapshot
    const snap = files.snapshotProject(SNAP, "test");
    writeFileSync(path.join(dir, "bot.py"), "v2");
    writeFileSync(path.join(dir, "added.py"), "new");
    files.restoreSnapshot(SNAP, snap.id);
    expect(readFileSync(path.join(dir, "bot.py"), "utf8")).toBe("v1");
    expect(existsSync(path.join(dir, "added.py"))).toBe(false); // added since: removed
    expect(readFileSync(path.join(dir, "big.bin")).length).toBe(6 * 1024 * 1024); // left out: kept
  });

  it("reads the console log from a cursor", () => {
    mkdirSync(files.LOG_DIR, { recursive: true });
    const log = path.join(files.LOG_DIR, `${uuid}.log`);
    writeFileSync(log, JSON.stringify({ ts: 1, stream: "stdout", line: "a" }) + "\n");
    const first = files.readLogs(uuid, undefined);
    expect(first.lines.map((l) => l.line)).toEqual(["a"]);
    writeFileSync(log, readFileSync(log, "utf8") + JSON.stringify({ ts: 2, stream: "stderr", line: "b" }) + "\n" + '{"ts":3');
    const next = files.readLogs(uuid, first.cursor);
    expect(next.lines.map((l) => l.line)).toEqual(["b"]);
    expect(files.readLogs(uuid, next.cursor).lines).toEqual([]);
  });
});
