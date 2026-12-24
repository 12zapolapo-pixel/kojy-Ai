/**
 * Files a bot keeps private (it runs as its own Linux user): one 0700 folder
 * or 0600 file must not stop its backup, Kojy's undo points or Kojy's checks
 * (2026-12-19: a private .config made every check fail, and Kojy undid good
 * fixes four times). Permissions don't bind root, so those tests need a
 * normal user; the ones about whose files get opened need root, separate
 * users and ACLs, and run on a server set up like production.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copyProject } from "../../../apps/runner/src/agent/copyProject.js";
import { openArgs } from "../../../apps/runner/src/openAccess.js";

const root = mkdtempSync(path.join(tmpdir(), "kojy-private-"));
const BOT = "11111111-2222-4333-8444-666666666666";
type Files = typeof import("../../../packages/shared/src/projects/files.js");
type Backups = typeof import("../../../packages/shared/src/projects/backups.js");
let f: Files, b: Backups, dir: string;

const isRoot = process.getuid?.() === 0;
const asUser = isRoot ? it.skip : it;
const hasAcl = spawnSync("setfacl", ["--version"]).status === 0 && spawnSync("setpriv", ["--version"]).status === 0;
const withUsers = isRoot && hasAcl ? it : it.skip;

beforeAll(async () => {
  process.env.PROJECTS_DIR = path.join(root, "projects");
  process.env.BACKUP_DIR = path.join(root, "backups");
  vi.resetModules();
  f = await import("../../../packages/shared/src/projects/files.js");
  b = await import("../../../packages/shared/src/projects/backups.js");
  dir = path.join(root, "projects", BOT);
  mkdirSync(path.join(dir, "data"), { recursive: true });
  mkdirSync(path.join(dir, ".config", "chromium"), { recursive: true });
  mkdirSync(path.join(dir, ".npm", "_cacache"), { recursive: true });
  writeFileSync(path.join(dir, "bot.py"), "print('hi')\n");
  writeFileSync(path.join(dir, "secret.py"), "TOKEN = 1\n");
  writeFileSync(path.join(dir, "data", "coins.json"), '{"amy":5}');
  writeFileSync(path.join(dir, ".npm", "_cacache", "big"), "x");
  symlinkSync("bot.py", path.join(dir, "link.py"));
  if (!isRoot) { chmodSync(path.join(dir, ".config"), 0); chmodSync(path.join(dir, "secret.py"), 0); }
});
afterAll(() => {
  if (!isRoot) { chmodSync(path.join(dir, ".config"), 0o700); chmodSync(path.join(dir, "secret.py"), 0o600); }
  rmSync(root, { recursive: true, force: true });
});

describe("a bot with private files", () => {
  asUser("is still listed, zipped, and kept in an undo copy (which leaves the private ones as they are)", async () => {
    const unreadable: string[] = [];
    expect(f.listFiles(BOT, unreadable).map((x) => x.path)).toEqual([".config", "bot.py", "data", "data/coins.json", "secret.py"]);
    expect(unreadable).toEqual([".config/"]);
    expect((await f.zipProject(BOT)).length).toBeGreaterThan(0);
    const snap = f.snapshotProject(BOT, "before");
    writeFileSync(path.join(dir, "bot.py"), "changed\n");
    f.restoreSnapshot(BOT, snap.id);
    expect(readFileSync(path.join(dir, "bot.py"), "utf8")).toBe("print('hi')\n");
    expect(existsSync(path.join(dir, "secret.py"))).toBe(true);
  });

  asUser("is backed up, with what couldn't be read named — never saved as an empty file, never removed by a restore", async () => {
    const night = await b.backupAllBots([{ uuid: BOT, name: "Amy's bot" }]);
    expect(night).toMatchObject({ saved: 1, failed: [], unreadable: ["Amy's bot: .config/", "Amy's bot: secret.py"] });
    const { entries } = await b.botArchiveEntries(BOT);
    expect(Object.keys(entries).sort()).toEqual(["bot.py", "data/coins.json"]);
    writeFileSync(path.join(dir, "data", "coins.json"), "{}");
    await b.restoreBotBackup(BOT, night.night);
    expect(readFileSync(path.join(dir, "data", "coins.json"), "utf8")).toBe('{"amy":5}');
    expect(existsSync(path.join(dir, "secret.py"))).toBe(true);
  });

  asUser("can be copied for a check: private files, sockets and caches are left out", async () => {
    const socket = net.createServer();
    await new Promise<void>((r) => socket.listen(path.join(dir, "s.sock"), () => r()));
    const work = mkdtempSync(path.join(root, "copy-"));
    const missed = await copyProject(dir, work, 20001, ["data"]);
    expect(readdirSync(work).sort()).toEqual(["bot.py", "link.py"]);
    expect(missed.sort()).toEqual([".config", "s.sock", "secret.py"]);
    await new Promise((r) => socket.close(r));
  });
});

describe("opening a bot's private files (its own Linux user does it)", () => {
  withUsers("gives the runner its access back, leaves dot folders and other users' files alone", () => {
    const uid = 20077, me = 1000;
    const home = path.join(root, "perm"); mkdirSync(home);
    chmodSync(root, 0o755);
    const mk = (rel: string, mode: number, isDir: boolean, owner = uid) => {
      const p = path.join(home, rel);
      if (isDir) mkdirSync(p); else writeFileSync(p, "x");
      chmodSync(p, mode); chownSync(p, owner, owner);
      return p;
    };
    chownSync(home, uid, uid);
    const save = mk("save", 0o700, true), db = mk("save/state.json", 0o600, false);
    const config = mk(".config", 0o700, true), ssh = mk(".ssh", 0o700, true), key = mk(".ssh/id", 0o600, false);
    const theirs = mk("root.txt", 0o600, false, 0);
    const as = (user: number, ...cmd: string[]) => spawnSync("setpriv", [`--reuid=${user}`, `--regid=${user}`, "--clear-groups", "--", ...cmd], { encoding: "utf8" });
    expect(as(me, "cat", db).status).not.toBe(0);
    as(uid, "find", ...openArgs(home, uid, me));
    expect(as(me, "cat", db).stdout).toBe("x");
    expect(as(me, "sh", "-c", `echo y > ${save}/new && rm ${save}/new`).status).toBe(0);
    for (const p of [config, ssh, key, theirs]) expect(statSync(p).mode & 0o077, p).toBe(0);
    expect(as(uid + 1, "cat", db).status).not.toBe(0); // other bots still can't
  });
});

describe("undo copies don't fill the disk", () => {
  it("keeps the newest within the size limit, and always the newest three", () => {
    const uuid = "11111111-2222-4333-8444-777777777777";
    const snaps = path.join(root, "projects", ".snapshots", uuid);
    mkdirSync(snaps, { recursive: true });
    for (let i = 1; i <= 8; i++) writeFileSync(path.join(snaps, `${1000 + i}.zip`), Buffer.alloc(i === 1 ? 10 : 1000));
    expect(f.pruneSnapshots(uuid, 5000)).toBe(2010); // the small, oldest one goes too: no gaps
    expect(readdirSync(snaps).sort()).toEqual(["1004.zip", "1005.zip", "1006.zip", "1007.zip", "1008.zip"]);
    f.pruneSnapshots(uuid, 1);
    expect(readdirSync(snaps).sort()).toEqual(["1006.zip", "1007.zip", "1008.zip"]);
  });
});
