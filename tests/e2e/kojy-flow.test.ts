/**
 * The whole path a user takes, on the real running stack with the scripted
 * fake AI: sign up → create a bot → Kojy writes and edits its code → Kojy's
 * checks pass → the bot runs and prints → it stops. Then Undo puts the code
 * back. Skips unless KOJY_E2E=1 and the stack answers (see vitest.e2e.config.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { ApiClient, runScript, stackUp, testAccount } from "../helpers/liveStack.js";

const up = await stackUp();
const test = up ? it : it.skip;

let api: ApiClient;
let cleanup = async () => undefined as void;
let id = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, get: () => Promise<T>, ok: (v: T) => boolean, ms = 90_000): Promise<T> {
  const until = Date.now() + ms;
  let last: T = await get();
  while (!ok(last)) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(last).slice(0, 400)}`);
    await sleep(1000);
    last = await get();
  }
  return last;
}

beforeAll(async () => {
  if (!up) return;
  const acct = await testAccount("e2e-flow");
  api = acct.api;
  cleanup = async () => { if (id) await api.call("projects.delete", { id }); await acct.cleanup(); };
});
afterAll(async () => { if (up) await cleanup(); });

describe("sign up → bot → Kojy edits → it runs", () => {
  test("creates a bot", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E flow bot" });
    expect(r.error).toBeUndefined();
    id = r.data.id;
  });

  test("Kojy writes a program, edits it, checks it and sets what starts it", async () => {
    const program = "import time\n\nGREETING = 'hello'\n\nprint(GREETING, flush=True)\nwhile True:\n    time.sleep(1)\n";
    const r = await runScript(api, id, [
      ["write_file", { path: "main.py", content: program }],
      ["edit_file", { path: "main.py", old_text: "GREETING = 'hello'", new_text: "GREETING = 'hello from kojy e2e'" }],
      ["check_code", {}],
      ["set_entrypoint", { entrypoint: "run: python main.py" }],
      "Your bot is ready.",
    ]);
    expect(r.tools.map((t) => t.tool)).toEqual(["write_file", "edit_file", "check_code", "set_entrypoint"]);
    for (const t of r.tools) expect(t.ok, `${t.tool}: ${t.summary} — ${t.content.slice(0, 300)}`).toBe(true);
    expect(r.reply).toContain("Your bot is ready.");
    const file = await api.query<{ content: string }>("projects.readFile", { id, path: "main.py" });
    expect(file.data.content).toContain("hello from kojy e2e");
    const project = await api.query<{ entrypoint: string }>("projects.get", { id });
    expect(project.data.entrypoint).toBe("run: python main.py");
  });

  test("the bot starts, prints, and stops", async () => {
    expect((await api.call("projects.start", { id })).error).toBeUndefined();
    await waitFor("the bot to run", () => api.query<{ status: string; statusMessage: string | null }>("projects.get", { id }).then((r) => r.data),
      (p) => p.status === "running" || p.status === "error" || p.status === "crashed", 180_000)
      .then((p) => expect(p.status, p.statusMessage ?? "").toBe("running"));
    const logs = await waitFor("its output", () => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id }).then((r) => r.data?.lines ?? []),
      (lines) => lines.some((l) => l.line.includes("hello from kojy e2e")), 60_000);
    expect(logs.some((l) => l.line.includes("hello from kojy e2e"))).toBe(true);
    expect((await api.call("projects.stop", { id })).error).toBeUndefined();
    await waitFor("the bot to stop", () => api.query<{ status: string }>("projects.get", { id }).then((r) => r.data), (p) => p.status === "stopped", 60_000);
  });

  test("Kojy can read the bot's console and undo its own change", async () => {
    const r = await runScript(api, id, [
      ["get_logs", { lines: 50 }],
      ["edit_file", { path: "main.py", old_text: "hello from kojy e2e", new_text: "changed again" }],
      ["undo_changes", {}],
      "Undone.",
    ]);
    expect(r.tools.map((t) => [t.tool, t.ok])).toEqual([["get_logs", true], ["edit_file", true], ["undo_changes", true]]);
    expect(r.tools[0]!.content).toContain("hello from kojy e2e");
    const file = await api.query<{ content: string }>("projects.readFile", { id, path: "main.py" });
    expect(file.data.content).toContain("hello from kojy e2e");
  });
});

describe("import from anywhere (step 27)", () => {
  let rid = "";
  afterAll(async () => { if (up && rid) await api.call("projects.delete", { id: rid }); });

  test("a Replit bot uploads and runs with no manual edits", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E Replit bot" });
    expect(r.error).toBeUndefined();
    rid = r.data.id;
    const zip = zipSync({
      ".replit": strToU8('run = "python3 main.py"\n'),
      "main.py": strToU8("import time\nfrom keep_alive import keep_alive\nfrom replit import db\n\ndb['runs'] = db.get('runs', 0) + 1\nprint('replit bot runs', db['runs'], flush=True)\nkeep_alive()\nwhile True:\n    time.sleep(1)\n"),
      "keep_alive.py": strToU8("from flask import Flask\nfrom threading import Thread\napp = Flask('')\n\ndef keep_alive():\n    Thread(target=lambda: app.run(host='0.0.0.0', port=8080)).start()\n"),
      "requirements.txt": strToU8("replit\nflask\n"),
    });
    const upload = await api.call<{ entrypoint: string; importNotes: string[] }>("projects.uploadZip", { id: rid, zipBase64: Buffer.from(zip).toString("base64") });
    expect(upload.error).toBeUndefined();
    expect(upload.data.entrypoint).toBe("run: python main.py");
    expect(upload.data.importNotes.join(" ")).toMatch(/keep_alive.*database/s);
    const files = await api.query<{ path: string }[]>("projects.listFiles", { id: rid });
    expect(files.data.map((f) => f.path)).not.toContain("keep_alive.py");

    expect((await api.call("projects.start", { id: rid })).error).toBeUndefined();
    await waitFor("the Replit bot to print", () => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id: rid }).then((x) => x.data?.lines ?? []),
      (lines) => lines.some((l) => l.line.includes("replit bot runs 1")), 180_000);
    const saved = await api.query<{ content: string }>("projects.readFile", { id: rid, path: "data/replit_db.json" });
    expect(JSON.parse(saved.data.content)).toEqual({ runs: 1 });
    await api.call("projects.stop", { id: rid });
  });

  test("Move to Secrets takes a token out of the code", async () => {
    const token = `ghp_${"A1b2".repeat(8)}`;
    expect((await api.call("projects.writeFile", { id: rid, path: "config.py", content: `GITHUB_TOKEN = "${token}"\n` })).error).toBeUndefined();
    const found = await api.query<{ file: string; line: number; name: string; preview: string }[]>("projects.codeTokens", { id: rid });
    expect(found.data).toEqual([{ file: "config.py", line: 1, label: "a GitHub token", name: "GITHUB_TOKEN", preview: "ghp_…1b2" }]);
    const moved = await api.call<{ name: string }>("projects.moveTokenToSecret", { id: rid, path: "config.py", line: 1 });
    expect(moved.data?.name).toBe("GITHUB_TOKEN");
    const file = await api.query<{ content: string }>("projects.readFile", { id: rid, path: "config.py" });
    expect(file.data.content).toBe('import os\nGITHUB_TOKEN = os.environ["GITHUB_TOKEN"]\n');
    const p = await api.query<{ secrets: { key: string }[] }>("projects.get", { id: rid });
    expect(p.data.secrets.map((s) => s.key)).toContain("GITHUB_TOKEN");
    expect(JSON.stringify(p.data)).not.toContain(token);
    expect((await api.query<unknown[]>("projects.codeTokens", { id: rid })).data).toEqual([]);
  });
});

describe("the new Highrise starters (step 29)", () => {
  const STARTERS = ["radio", "teleport", "casino", "vip", "follow", "tipgoal", "quests", "leveling", "giveaway"];
  const made: string[] = [];
  afterAll(async () => { if (up) for (const id of made) await api.call("projects.delete", { id }); });

  test("each one's report card is green on day one", async () => {
    for (const templateId of STARTERS) {
      const r = await api.call<{ id: string }>("projects.create", { name: `E2E ${templateId}`, templateId });
      expect(r.error, templateId).toBeUndefined();
      made.push(r.data.id);
    }
    // All at once: each installs its packages and tries its commands in the fake room.
    await Promise.all(made.map((id) => api.call("projects.runReport", { id })));
    const cards = await Promise.all(made.map((id) => waitFor("the report card", () => api.query<{ running: boolean; report: { reds: number; sections: { title: string; lines: { mark: string; text: string }[] }[] } | null }>("projects.report", { id }).then((x) => x.data),
      (d) => !!d && !d.running && !!d.report, 420_000)));
    cards.forEach((c, i) => {
      const reds = c.report!.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad").map((l) => `${s.title}: ${l.text}`));
      expect(reds, STARTERS[i]).toEqual([]);
    });
  }, 480_000);
});
