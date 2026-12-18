/**
 * The whole path a user takes, on the real running stack with the scripted
 * fake AI: sign up → create a bot → Kojy writes and edits its code → Kojy's
 * checks pass → the bot runs and prints → it stops. Then Undo puts the code
 * back. Skips unless KOJY_E2E=1 and the stack answers (see vitest.e2e.config.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { ApiClient, apiUrl, removeAccount, runScript, stackUp, testAccount } from "../helpers/liveStack.js";

const up = await stackUp();
const test = up ? it : it.skip;

let api: ApiClient;
let cleanup = async () => undefined as void;
let id = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, get: () => Promise<T>, ok: (v: T) => boolean, ms = 90_000, every = 1000): Promise<T> {
  const until = Date.now() + ms;
  let last: T = await get();
  while (!ok(last)) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(last).slice(0, 400)}`);
    await sleep(every);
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

describe.each([
  ["the new Highrise starters (step 29)", ["radio", "teleport", "casino", "vip", "follow", "tipgoal", "quests", "leveling", "giveaway"]],
  ["the Discord starters (step 31)", ["moderation", "economy", "tickets", "leveling", "welcome", "polls", "roles", "music"].map((x) => `discord-${x}`)],
  ["the Telegram starter (step 33)", ["telegram-group"]],
])("%s", (_name, STARTERS) => {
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
      (d) => !!d && !d.running && !!d.report, 420_000, 5000))); // many at once: stay under the API's rate limit
    // The owner's own token is the one red a new Discord or Telegram bot may have: nothing else.
    const reds = Object.fromEntries(cards.map((c, i) => [STARTERS[i], c.report!.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad").map((l) => `${s.title}: ${l.text}`))
      .filter((r) => r !== "Secrets: DISCORD_TOKEN not set" && r !== "Secrets: TELEGRAM_TOKEN not set")]));
    expect(reds).toEqual(Object.fromEntries(STARTERS.map((id) => [id, []])));
  }, 480_000);
});

describe("one bot in many rooms (step 30)", () => {
  const ids: string[] = [];
  afterAll(async () => { if (up) for (const id of ids.reverse()) await api.call("projects.delete", { id }); });

  test("a copy gets the code and other secrets, its own room, and later code from the original", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E rooms A", templateId: "greeter" });
    expect(r.error).toBeUndefined();
    ids.push(r.data.id);
    const a = r.data.id;
    for (const [key, value] of [["HIGHRISE_ROOM_ID", "room-a-123"], ["HIGHRISE_BOT_TOKEN", "token-a-1234567890"], ["GREETING", "hey"]]) {
      expect((await api.call("projects.setSecret", { id: a, key, value })).error).toBeUndefined();
    }
    expect((await api.call("projects.writeFile", { id: a, path: "data/visits.json", content: "{\"a\": 1}" })).error).toBeUndefined();

    const c = await api.call<{ id: string }>("projects.copyToRoom", { id: a, name: "E2E rooms B", roomId: "room-b-456", botToken: "token-b-1234567890" });
    expect(c.error).toBeUndefined();
    ids.push(c.data.id);
    const b = c.data.id;
    const bot = await api.query<{ entrypoint: string; secrets: { key: string }[] }>("projects.get", { id: b });
    expect(bot.data.entrypoint).toBe("bot:GreeterBot");
    expect(bot.data.secrets.map((s) => s.key).sort()).toEqual(["GREETING", "HIGHRISE_BOT_TOKEN", "HIGHRISE_ROOM_ID"]);
    const files = (await api.query<{ path: string }[]>("projects.listFiles", { id: b })).data.map((f) => f.path);
    expect(files).toContain("bot.py");
    expect(files).not.toContain("data/visits.json");

    const group = await api.query<{ name: string; original: boolean; me: boolean }[]>("projects.copies", { id: b });
    expect(group.data.map((g) => [g.name, g.original, g.me])).toEqual([["E2E rooms A", true, false], ["E2E rooms B", false, true]]);

    // A change in the copy goes back to the original; the original's data stays.
    expect((await api.call("projects.writeFile", { id: b, path: "extra.py", content: "X = 1\n" })).error).toBeUndefined();
    const sent = await api.call<{ sent: number }>("projects.sendToCopies", { id: b });
    expect(sent.data?.sent).toBe(1);
    expect((await api.query<{ content: string }>("projects.readFile", { id: a, path: "extra.py" })).data.content).toBe("X = 1\n");
    expect((await api.query<{ content: string }>("projects.readFile", { id: a, path: "data/visits.json" })).data.content).toBe("{\"a\": 1}");
  });
});

describe("the Discord panel (step 32)", () => {
  let id = "";
  afterAll(async () => { if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });

  test("invite link from the code, live servers and syncs, command stats, and sync to the test server", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E discord panel", templateId: "discord-economy" });
    expect(r.error).toBeUndefined();
    id = r.data.id;
    const appId = "123456789012345678";
    await api.call("projects.setSecret", { id, key: "DISCORD_TOKEN", value: `${Buffer.from(appId).toString("base64").replace(/=+$/, "")}.Gx0000.fake` });
    await api.call("projects.setSecret", { id, key: "DISCORD_GUILD_ID", value: "987654321098765432" });
    // What the Discord hook sends from a real bot, without logging in to Discord.
    const events = [
      { k: "command", n: "/pay", a: 40, d: "ok" }, { k: "command", n: "/pay", a: 1500, d: "ValueError" }, { k: "command", n: "/daily", a: 5, d: "ok" },
      { k: "dc_guilds", a: 3, d: "120" }, { k: "dc_sync", a: 6, d: "global" },
    ];
    await api.call("projects.writeFile", { id, path: "requirements.txt", content: "" });
    await api.call("projects.writeFile", { id, path: "main.py", content: `import json, os, time\nout = os.fdopen(3, "w", buffering=1)\nfor e in ${JSON.stringify(events)}:\n    out.write(json.dumps(e) + "\\n")\ntime.sleep(600)\n` });
    expect((await api.call("projects.start", { id })).error).toBeUndefined();

    type Panel = { invite: { url: string; permissions: string[] } | null; testServer: string | null; live: { servers: number; members: number; syncs: { scope: string; commands: number }[] } | null;
      stats: { commands: { name: string; uses: number; errors: number; maxMs: number }[]; perDay: { uses: number }[] } };
    const d = await waitFor("the Discord panel", () => api.query<Panel>("projects.discord", { id }).then((x) => x.data),
      (p) => !!p?.live?.syncs.length && p.stats.commands.length === 2, 120_000, 2000);
    expect(d.invite?.url).toContain(`client_id=${appId}`);
    expect(d.invite?.url).toContain("guild_id=987654321098765432");
    expect(d.invite?.permissions).toContain("Send Messages");
    expect(d.testServer).toBe("987654321098765432");
    expect(d.live).toMatchObject({ servers: 3, members: 120, syncs: [{ scope: "global", commands: 6 }] });
    expect(d.stats.commands).toEqual([
      expect.objectContaining({ name: "/pay", uses: 2, errors: 1, maxMs: 1500 }),
      expect.objectContaining({ name: "/daily", uses: 1, errors: 0 }),
    ]);
    expect(d.stats.perDay.reduce((n, x) => n + x.uses, 0)).toBe(3);

    // The hook (loaded by Python itself) answers on fd 4: this bot never connected to Discord.
    const sync = await api.call("projects.discordSync", { id });
    expect(sync.error?.message).toContain("isn't connected to Discord yet");
  }, 180_000);
});

describe("Node.js bots (step 34)", () => {
  const ids: string[] = [];
  afterAll(async () => { if (up) for (const id of ids) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });
  const logsOf = (id: string) => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id }).then((r) => (r.data?.lines ?? []).map((l) => l.line));

  test("installs its npm packages, runs, and is restarted after a crash", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E node bot" });
    expect(r.error).toBeUndefined();
    const id = r.data.id;
    ids.push(id);
    await api.call("projects.writeFile", { id, path: "package.json", content: JSON.stringify({ name: "e2e-node", version: "1.0.0", private: true, dependencies: { ms: "^2.1.3" } }) });
    // First run: crashes on purpose; the restart finds the marker and stays up.
    await api.call("projects.writeFile", { id, path: "index.js", content: `const fs = require("fs");
const ms = require("ms");
fs.mkdirSync("data", { recursive: true });
if (!fs.existsSync("data/crashed-once")) { fs.writeFileSync("data/crashed-once", "1"); console.log("crashing on purpose"); throw new Error("first run crash"); }
console.log("node bot up, an hour is " + ms("1h") + " ms, secret " + (process.env.E2E_SECRET ? "set" : "missing"));
setInterval(() => {}, 1000);
` });
    await api.call("projects.setSecret", { id, key: "E2E_SECRET", value: "x" });
    expect((await api.call("projects.update", { id, entrypoint: "run: node index.js" })).error).toBeUndefined();
    expect((await api.call("projects.start", { id })).error).toBeUndefined();
    const lines = await waitFor("the bot up after its crash", () => logsOf(id), (l) => l.some((x) => x.includes("node bot up")), 240_000, 2000);
    expect(lines.some((x) => x.includes("Installing Node.js packages"))).toBe(true);
    expect(lines.some((x) => x.includes("crashing on purpose"))).toBe(true);
    expect(lines.find((x) => x.includes("node bot up"))).toContain("an hour is 3600000 ms, secret set");
    const p = await waitFor("running", () => api.query<{ status: string; restartCount: number }>("projects.get", { id }).then((x) => x.data), (d) => d.status === "running", 30_000);
    expect(p.restartCount).toBeGreaterThanOrEqual(1);
  }, 300_000);

  test("the discord.js starter installs discord.js and asks for its token", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E discord.js", templateId: "node-discordjs" });
    expect(r.error).toBeUndefined();
    ids.push(r.data.id);
    expect((await api.call("projects.start", { id: r.data.id })).error).toBeUndefined();
    // require("discord.js") runs first: reaching the token check means it installed and loaded.
    const lines = await waitFor("the token message", () => logsOf(r.data.id), (l) => l.some((x) => x.includes("Set DISCORD_TOKEN in Secrets")), 300_000, 3000);
    expect(lines.some((x) => x.includes("Cannot find module"))).toBe(false);
  }, 360_000);
});

describe("choosing the Python version (step 34)", () => {
  let id = "";
  afterAll(async () => { if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });
  const logsOf = () => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id }).then((r) => (r.data?.lines ?? []).map((l) => l.line));

  test("a bot runs on the Python it picks, and its environment is rebuilt when that changes", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E python version" });
    id = r.data.id;
    await api.call("projects.writeFile", { id, path: "main.py", content: "import sys, time\nprint('running on python', '%d.%d' % sys.version_info[:2], flush=True)\ntime.sleep(600)\n" });
    expect((await api.call("projects.update", { id, entrypoint: "run: python main.py", pythonVersion: "3.12" })).error).toBeUndefined();
    expect((await api.query<{ pythonVersion: string }>("projects.get", { id })).data.pythonVersion).toBe("3.12");
    await api.call("projects.start", { id });
    await waitFor("python 3.12", logsOf, (l) => l.some((x) => x.includes("running on python 3.12")), 120_000, 2000);

    await api.call("projects.stop", { id });
    expect((await api.call("projects.update", { id, pythonVersion: "3.13" })).error).toBeUndefined();
    await api.call("projects.start", { id });
    const lines = await waitFor("python 3.13", logsOf, (l) => l.some((x) => x.includes("running on python 3.13")), 120_000, 2000);
    expect(lines.some((x) => x.includes("Rebuilding the Python environment for Python 3.13"))).toBe(true);

    // A Highrise bot stays on 3.11.
    const hr = await api.call("projects.update", { id, entrypoint: "bot:MyBot", pythonVersion: "3.12" });
    expect(hr.error?.message).toContain("Highrise bots run on Python 3.11");
  }, 300_000);
});

describe("a web address per bot (step 34)", () => {
  let id = "";
  afterAll(async () => { if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });

  test("the bot's page is served at /b/<id>/, with an optional password, and redirects stay under it", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E web bot" });
    id = r.data.id;
    await api.call("projects.writeFile", { id, path: "main.py", content: `import os
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/old":
            self.send_response(302); self.send_header("Location", "/new"); self.end_headers(); return
        body = ("hello from the bot at " + self.path + " prefix " + self.headers.get("x-forwarded-prefix", "")).encode()
        self.send_response(200); self.send_header("Content-Type", "text/plain"); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        data = self.rfile.read(int(self.headers.get("content-length", 0)))
        self.send_response(200); self.end_headers(); self.wfile.write(b"got " + data)
print("listening on", os.environ["PORT"], flush=True)
HTTPServer(("0.0.0.0", int(os.environ["PORT"])), H).serve_forever()
` });
    await api.call("projects.update", { id, entrypoint: "run: python main.py" });
    const url = `${apiUrl()}/b/${id}/`;
    expect((await fetch(url)).status).toBe(404); // off by default

    const on = await api.call<{ web: { on: boolean; path: string } }>("projects.setWeb", { id, on: true });
    expect(on.data.web).toMatchObject({ on: true, path: `/b/${id}/` });
    await api.call("projects.start", { id });
    const page = await waitFor("the page", () => fetch(`${url}hello?x=1`).then(async (res) => ({ status: res.status, body: await res.text() })), (x) => x.status === 200, 60_000, 1000);
    expect(page.body).toBe(`hello from the bot at /hello?x=1 prefix /b/${id}`);
    // Security S3: the bot's page gets an opaque origin, away from the website's sign-in token.
    const shown = await fetch(`${url}hello`);
    expect(shown.headers.get("content-security-policy")).toMatch(/^sandbox /);
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await (await fetch(`${url}hook`, { method: "POST", body: "ping" })).text()).toBe("got ping");
    const moved = await fetch(`${url}old`, { redirect: "manual" });
    expect(moved.headers.get("location")).toBe(`/b/${id}/new`);

    // A custom name reaches the same bot, and links stay under the name.
    const name = `e2e-web-${Date.now() % 1_000_000}`;
    const named = await api.call<{ web: { path: string } }>("projects.setWebName", { id, name });
    expect(named.data.web.path).toBe(`/b/${name}/`);
    expect(await (await fetch(`${apiUrl()}/b/${name}/hello`)).text()).toBe(`hello from the bot at /hello prefix /b/${name}`);
    expect((await fetch(`${apiUrl()}/b/${name}/old`, { redirect: "manual" })).headers.get("location")).toBe(`/b/${name}/new`);

    await api.call("projects.setWeb", { id, on: true, password: "secret123" });
    expect((await fetch(url)).status).toBe(401);
    const auth = { authorization: `Basic ${Buffer.from("x:secret123").toString("base64")}` };
    expect((await fetch(url, { headers: auth })).status).toBe(200);
    expect((await fetch(url, { headers: { authorization: `Basic ${Buffer.from("x:wrong").toString("base64")}` } })).status).toBe(401);
  }, 180_000);
});

describe("scheduled jobs (step 34)", () => {
  let id = "";
  afterAll(async () => { if (up && id) await api.call("projects.delete", { id }); });
  type Job = { id: number; command: string; lastRunAt: string | null; lastExit: number | null; lastOutput: string | null; nextRunAt: string | null };
  const jobs = () => api.query<Job[]>("projects.jobs", { id }).then((r) => r.data);

  test("a job runs on its schedule and with Run now, with the bot's secrets; a failure is kept", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E jobs" });
    id = r.data.id;
    await api.call("projects.writeFile", { id, path: "report.py", content: "import os\nprint('report done, secret', os.environ.get('E2E_SECRET'))\n" });
    await api.call("projects.setSecret", { id, key: "E2E_SECRET", value: "s3" });
    expect((await api.call("projects.jobAdd", { id, command: "python report.py", schedule: "* * * * *" })).error?.message).toContain("at most every 5 minutes");
    expect((await api.call("projects.jobAdd", { id, command: "python report.py", schedule: "0 9 * *" })).error?.message).toContain("5 parts");

    // Scheduled: the next minute, in UTC.
    const next = new Date(Date.now() + 60_000);
    const add = await api.call<{ id: number }>("projects.jobAdd", { id, command: "python report.py", schedule: `${next.getUTCMinutes()} ${next.getUTCHours()} * * *`, timezone: "UTC" });
    expect(add.error).toBeUndefined();
    expect((await jobs())[0]!.nextRunAt).toBeTruthy();
    const ran = await waitFor("the scheduled run", jobs, (j) => j[0]!.lastExit === 0, 150_000, 3000);
    expect(ran[0]!.lastOutput).toContain("report done, secret s3");

    const bad = await api.call<{ id: number }>("projects.jobAdd", { id, command: "python -c 'import sys; print(\"oops\"); sys.exit(3)'", schedule: "0 3 * * 1" });
    expect((await api.call("projects.jobRun", { id, jobId: bad.data.id })).error).toBeUndefined();
    const failed = await waitFor("the failed run", jobs, (j) => j.find((x) => x.id === bad.data.id)?.lastExit === 3, 60_000, 2000);
    expect(failed.find((x) => x.id === bad.data.id)!.lastOutput).toContain("oops");
    const logs = (await api.query<{ lines: { line: string }[] }>("projects.getLogs", { id })).data.lines.map((l) => l.line);
    expect(logs.some((l) => l.includes("[job: python report.py] report done"))).toBe(true);
  }, 240_000);
});

describe("limits for each bot (step 35)", () => {
  let id = "";
  afterAll(async () => { if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });
  const logsOf = () => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id }).then((r) => (r.data?.lines ?? []).map((l) => l.line));

  test("memory is graphed; near the limit the console warns; over it the bot is stopped as out of memory", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E memory" });
    id = r.data.id;
    // Grows 20 MB a second (written, so it's really in memory) up to 300 MB.
    await api.call("projects.writeFile", { id, path: "main.py", content: "import time\nchunks = []\nfor i in range(15):\n    chunks.append(b'x' * (20 * 1024 * 1024))\n    print('using', (i + 1) * 20, 'MB', flush=True)\n    time.sleep(1)\ntime.sleep(600)\n" });
    expect((await api.call("projects.update", { id, entrypoint: "run: python main.py", memoryLimitMb: 128 })).error).toBeUndefined();
    expect((await api.call("projects.update", { id, memoryLimitMb: 64 })).error).toBeDefined(); // 128 MB at least
    await api.call("projects.start", { id });
    const lines = await waitFor("the memory stop", logsOf, (l) => l.some((x) => x.includes("✖ Stopped: it used")), 90_000, 2000);
    expect(lines.some((x) => /⚠ Using \d+ MB of its 128 MB memory limit/.test(x))).toBe(true);
    const res = await api.query<{ samples: { mb: number }[]; limitMb: number; diskMb: number }>("projects.resources", { id });
    expect(res.data.limitMb).toBe(128);
    expect(Math.max(...res.data.samples.map((s) => s.mb))).toBeGreaterThan(115);
    const incidents = await waitFor("the problem", () => api.query<{ category: string; summary: string }[]>("projects.incidents", { id }).then((x) => x.data),
      (list) => list.some((i) => i.category === "out_of_memory"), 30_000, 2000);
    expect(incidents.find((i) => i.category === "out_of_memory")!.summary).toContain("too much memory");
  }, 150_000);
});

describe("alerts that reach you (step 36), uptime and logs (step 37)", () => {
  // The runner and API send Telegram messages to KOJY_TELEGRAM_API: here, this test's own fake Telegram.
  const tgUrl = process.env.KOJY_TELEGRAM_API ?? "";
  const tgTest = up && /^http:\/\/127\.0\.0\.1:\d+$/.test(tgUrl) ? it : it.skip;
  let id = "";
  const got: { path: string; text: string; at: number }[] = [];
  let server: import("node:http").Server | null = null;
  beforeAll(async () => {
    if (!tgUrl) return;
    const http = await import("node:http");
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try { got.push({ path: req.url ?? "", text: JSON.parse(body).text ?? "", at: Date.now() }); } catch { /* not JSON */ }
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true,"result":{}}');
      });
    });
    await new Promise<void>((r) => server!.listen(Number(new URL(tgUrl).port), "127.0.0.1", r));
  });
  afterAll(async () => {
    if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); }
    if (up) await api.call("projects.setAlertSettings", { telegram: null });
    server?.close();
  });

  tgTest("a bot that stops is reported within 2 minutes, once, and again when it's back", async () => {
    expect((await api.call("projects.setAlertSettings", { discordWebhook: "https://example.com/hook" })).error?.message).toMatch(/isn't a Discord webhook/);
    expect((await api.call("projects.setAlertSettings", { telegram: { token: "nope", chatId: "1" } })).error?.message).toMatch(/Telegram bot token/);
    const token = "123456789:AAEe2eTestTokenForKojyAlerts0123456789";
    expect((await api.call("projects.setAlertSettings", { telegram: { token, chatId: "424242" } })).error).toBeUndefined();
    const settings = await api.query<{ telegram: { chatId: string } | null }>("projects.alertSettings", {});
    expect(settings.data.telegram).toEqual({ chatId: "424242" });
    expect(JSON.stringify(settings.data)).not.toContain("AAEe2e"); // the token never comes back

    const t = await api.call<{ sent: string[] }>("projects.testAlert", {});
    expect(t.data.sent).toEqual(["Telegram"]);
    expect(got.at(-1)!.path).toBe(`/bot${token}/sendMessage`);
    expect(got.at(-1)!.text).toContain("KojyAI test alert");

    const r = await api.call<{ id: string }>("projects.create", { name: "E2E alerts" });
    id = r.data.id;
    // Runs only once a file "ok" exists; until then it stops at once, every time.
    await api.call("projects.writeFile", { id, path: "main.py", content: "import os, sys, time\nif not os.path.exists('ok'):\n    print('no ok file, stopping', flush=True)\n    sys.exit(3)\nprint('running', flush=True)\ntime.sleep(600)\n" });
    await api.call("projects.update", { id, entrypoint: "run: python main.py" });
    const start = Date.now();
    await api.call("projects.start", { id });
    const ours = () => got.filter((g) => g.text.includes("E2E alerts"));
    await waitFor("the alert", async () => ours(), (l) => l.some((g) => /E2E alerts (is down|keeps crashing)/.test(g.text)), 120_000, 2000);
    const first = ours().find((g) => /is down|keeps crashing/.test(g.text))!;
    expect(first.at - start).toBeLessThan(120_000);
    // One message per problem, not one per crash.
    await sleep(25_000);
    for (const kind of ["is down", "keeps crashing"]) expect(ours().filter((g) => g.text.includes(kind)).length).toBeLessThanOrEqual(1);
    const list = await api.query<{ kind: string; sentTo: string | null; closedAt: string | null }[]>("projects.alerts", { id });
    expect(list.data.some((a) => a.sentTo === "Telegram" && !a.closedAt)).toBe(true);

    // Fixed: it runs, the alerts close, and a sent "down" says it's back.
    await api.call("projects.writeFile", { id, path: "ok", content: "1" });
    await api.call("projects.restart", { id });
    const closed = await waitFor("the alerts to close", () => api.query<{ kind: string; closedAt: string | null }[]>("projects.alerts", { id }).then((x) => x.data),
      (l) => l.every((a) => a.closedAt), 90_000, 3000);
    expect(closed.length).toBeGreaterThan(0);
    if (ours().some((g) => g.text.includes("is down"))) expect(ours().some((g) => g.text.includes("E2E alerts is running again"))).toBe(true);

    // Step 37: the whole log is searchable and downloadable; the history shows the downtime and the alert.
    const found = await api.query<{ lines: { line: string }[]; total: number }>("projects.searchLogs", { id, q: "NO OK file" });
    expect(found.data.total).toBeGreaterThanOrEqual(2);
    expect(found.data.lines.every((l) => l.line.includes("no ok file"))).toBe(true);
    expect((await api.query<{ text: string }>("projects.logText", { id })).data.text).toMatch(/\[stdout\] running/);
    const hist = await api.query<{ uptime30: number; days: { uptime: number | null }[]; events: { kind: string; text: string }[] }>("projects.history", { id });
    expect(hist.data.days).toHaveLength(30);
    expect(hist.data.events.some((e) => e.kind === "alert" && e.text.includes("(sent to Telegram)"))).toBe(true);
    if (ours().some((g) => g.text.includes("is down"))) expect(hist.data.uptime30).toBeLessThan(100);

    // Switched off for this bot: nothing is sent.
    expect((await api.call<{ alertsEnabled: boolean }>("projects.update", { id, alertsEnabled: false })).data.alertsEnabled).toBe(false);
  }, 240_000);
});

describe("the bot page (step 39)", () => {
  let id = "";
  afterAll(async () => { if (up && id) { await api.call("projects.stop", { id }); await api.call("projects.delete", { id }); } });

  test("Run asks for the secrets the code can't start without, instead of crash-looping", async () => {
    const r = await api.call<{ id: string }>("projects.create", { name: "E2E needs secrets" });
    id = r.data.id;
    await api.call("projects.writeFile", { id, path: "main.py", content: "import os, time\nTOKEN = os.environ['SHOP_TOKEN']\nMODE = os.getenv('MODE', 'fast')\nprint('started with a token', flush=True)\ntime.sleep(600)\n" });
    await api.call("projects.update", { id, entrypoint: "run: python main.py" });
    const first = await api.call<{ success: boolean; missingSecrets?: string[] }>("projects.start", { id, checkSecrets: true });
    expect(first.data).toEqual({ success: false, missingSecrets: ["SHOP_TOKEN"] });
    const p = await api.query<{ desiredState: string }>("projects.get", { id });
    expect(p.data.desiredState).toBe("stopped"); // not started
    await api.call("projects.setSecret", { id, key: "SHOP_TOKEN", value: "abc" });
    expect((await api.call<{ success: boolean }>("projects.start", { id, checkSecrets: true })).data.success).toBe(true);
    await waitFor("the bot's output", () => api.query<{ lines: { line: string }[] }>("projects.getLogs", { id }).then((x) => x.data.lines.map((l) => l.line)),
      (l) => l.includes("started with a token"), 60_000, 2000);
  }, 90_000);

  test("Ctrl+K finds bots, files, code and commands; any two versions compare", async () => {
    const hits = await api.query<{ kind: string; bot: string; label: string; path?: string }[]>("studio.search", { q: "SHOP_TOKEN" });
    expect(hits.data.some((h) => h.kind === "code" && h.bot === id && h.label === "main.py:2")).toBe(true);
    const byName = await api.query<{ kind: string; bot: string }[]>("studio.search", { q: "needs secrets" });
    expect(byName.data.some((h) => h.kind === "bot" && h.bot === id)).toBe(true);

    // Two owner edits a while apart make two versions; comparing them shows the edit between.
    await api.call("projects.writeFile", { id, path: "extra.py", content: "A = 1\n" });
    const snaps = await api.query<{ id: string }[]>("projects.snapshots", { id });
    expect(snaps.data.length).toBeGreaterThan(0);
    const now = await api.query<{ files: { path: string; change: string }[] }>("projects.snapshotDiff", { id, snapshotId: snaps.data.at(-1)!.id });
    expect(now.data.files.some((f) => f.path === "extra.py" && f.change === "removed")).toBe(true);
    if (snaps.data.length >= 2) {
      const two = await api.query<{ files: unknown[] }>("projects.snapshotDiff", { id, snapshotId: snaps.data.at(-1)!.id, against: snaps.data[0]!.id });
      expect(Array.isArray(two.data.files)).toBe(true);
    }
  });

  test("Settings → Account changes the display name and timezone", async () => {
    expect((await api.call("auth.updateProfile", { displayName: "E2E Person", timezone: "Europe/London" })).error).toBeUndefined();
    const me = await api.query<{ displayName: string; timezone: string }>("auth.me", {});
    expect(me.data).toMatchObject({ displayName: "E2E Person", timezone: "Europe/London" });
    expect((await api.call("auth.updateProfile", { timezone: "Mars/Base" })).error?.message).toMatch(/isn't a time zone/);
    expect((await api.call("auth.changeEmail", { email: "someone-else@kojyai-test.com", password: "wrong password" })).error?.message).toMatch(/Password incorrect/);
  });
});

describe("teams and public pages (step 40)", () => {
  let a: Awaited<ReturnType<typeof testAccount>> | null = null;
  let b: Awaited<ReturnType<typeof testAccount>> | null = null;
  let bot = "";
  let laterEmail = "";
  afterAll(async () => {
    if (!up) return;
    if (bot && a) await a.api.call("projects.delete", { id: bot });
    if (laterEmail && a) await a.db.query("delete from team_invites where email = $1", [laterEmail]).catch(() => undefined);
    await b?.cleanup(); await a?.cleanup();
  });

  test("a viewer can look but not change; an editor can change but not delete; the feed says who did what", async () => {
    a = await testAccount("e2e-owner");
    b = await testAccount("e2e-mate");
    bot = (await a.api.call<{ id: string }>("projects.create", { name: "E2E Team Bot" })).data.id;
    await a.api.call("projects.writeFile", { id: bot, path: "bot.py", content: "import discord\n@bot.tree.command(name=\"ping\")\nasync def ping(i): ...\n" });

    expect((await a.api.call<{ status: string }>("team.invite", { email: b.email, teamRole: "viewer" })).data.status).toBe("added");
    const mine = await b.api.query<{ teams: { id: number; name: string; teamRole: string }[] }>("team.mine", {});
    const theirs = mine.data.teams.find((t) => t.teamRole === "viewer")!;
    expect(theirs).toBeTruthy();
    await b.api.call("auth.switchOrg", { orgId: String(theirs.id) });
    const list = await b.api.query<{ id: string }[]>("projects.list", {});
    expect(list.data.some((p) => p.id === bot)).toBe(true);
    const denied = await b.api.call("projects.update", { id: bot, name: "Renamed by viewer" });
    expect(denied.error?.code).toBe("FORBIDDEN");
    expect(denied.error?.message).toMatch(/viewer/);

    const team = await a.api.query<{ members: { userId: number; email: string | null }[] }>("team.get", {});
    const mate = team.data.members.find((m) => m.email === b!.email)!;
    await a.api.call("team.setRole", { userId: mate.userId, teamRole: "editor" });
    expect((await b.api.call("projects.update", { id: bot, name: "Renamed by editor" })).error).toBeUndefined();
    expect((await b.api.call("projects.delete", { id: bot })).error?.code).toBe("FORBIDDEN");
    // Editors can't manage the team.
    expect((await b.api.call("team.invite", { email: "x@kojyai-test.com" })).error?.code).toBe("FORBIDDEN");

    const feed = await a.api.query<{ what: string; bot: string | null }[]>("team.activity", {});
    expect(feed.data.some((f) => f.what === "projects: update" && f.bot === "Renamed by editor")).toBe(true);
    expect(feed.data.some((f) => f.what === "changed a role")).toBe(true);

    // Someone without an account yet joins when they sign up with the invited email.
    laterEmail = `e2e-later-${Date.now()}@kojyai-test.com`;
    expect((await a.api.call<{ status: string }>("team.invite", { email: laterEmail, teamRole: "viewer" })).data.status).toBe("invited");
    const later = new ApiClient();
    const reg = await later.call("auth.register", { email: laterEmail, username: `later${Date.now() % 1e8}`, password: "SecureTestPass!99" });
    expect(reg.error).toBeUndefined();
    const joined = await a.db.query("select m.team_role from org_members m join users u on u.id = m.user_id where u.email = $1 and m.team_role = 'viewer'", [laterEmail]);
    expect(joined.rowCount).toBe(1);
    await removeAccount(a.db, laterEmail);
  }, 60_000);

  test("a public page shows the name, about and commands to anyone, until it's made private", async () => {
    const slug = `e2e-team-${Date.now() % 1e8}`;
    const on = await a!.api.call<{ slug: string }>("projects.setPublic", { id: bot, slug, about: "Says pong.", invite: "https://discord.com/oauth2/authorize?client_id=1" });
    expect(on.data.slug).toBe(slug);
    const anyone = new ApiClient();
    const page = await anyone.query<{ name: string; about: string; commands: string[]; platform: string; online: boolean; invite: string }>("public.bot", { slug });
    expect(page.data).toMatchObject({ name: "Renamed by editor", about: "Says pong.", commands: ["/ping"], platform: "discord", online: false });
    expect(JSON.stringify(page.data)).not.toMatch(/bot\.py|ownerId|uuid/);
    // Two bots can't share an address.
    const other = (await a!.api.call<{ id: string }>("projects.create", { name: "E2E Other" })).data.id;
    expect((await a!.api.call("projects.setPublic", { id: other, slug })).error?.code).toBe("CONFLICT");
    await a!.api.call("projects.delete", { id: other });
    await a!.api.call("projects.setPublic", { id: bot, slug: null });
    expect((await anyone.query("public.bot", { slug })).error?.code).toBe("NOT_FOUND");
  });
});

describe("security (step 41)", () => {
  let acct: Awaited<ReturnType<typeof testAccount>> | null = null;
  afterAll(async () => { await acct?.cleanup(); });

  test("two-step sign-in: a code after the password, each code once, recovery codes work once", async () => {
    const { totpAt } = await import("../../apps/api/src/modules/auth/totp.js");
    acct = await testAccount("e2e-2fa");
    const { secret } = (await acct.api.call<{ secret: string; url: string }>("auth.twoFactorStart", {})).data;
    expect((await acct.api.call("auth.twoFactorEnable", { code: "000000" })).error?.code).toBe("BAD_REQUEST");
    const firstCode = totpAt(secret, Date.now());
    const on = await acct.api.call<{ recoveryCodes: string[] }>("auth.twoFactorEnable", { code: firstCode });
    expect(on.data.recoveryCodes).toHaveLength(10);

    const fresh = new ApiClient();
    const creds = { email: acct.email, password: "SecureTestPass!99" };
    expect((await fresh.call("auth.login", creds)).data).toEqual({ twoFactor: true });
    // The code just used to turn it on can't be used again (the same code, not a
    // fresh one: a 30-second step can roll over between these two lines).
    expect((await fresh.call("auth.login", { ...creds, code: firstCode })).error?.code).toBe("UNAUTHORIZED");
    const rec = on.data.recoveryCodes[0]!;
    const viaRecovery = await fresh.call<{ sessionId: string }>("auth.login", { ...creds, code: rec });
    expect(viaRecovery.data.sessionId).toBeTruthy();
    expect((await fresh.call("auth.login", { ...creds, code: rec })).error?.code).toBe("UNAUTHORIZED");
    const status = await acct.api.query<{ on: boolean; recoveryLeft: number }>("auth.twoFactorStatus", {});
    expect(status.data).toMatchObject({ on: true, recoveryLeft: 9 });

    // Devices: the new sign-in shows up, and "sign out all others" ends it.
    const devices = await acct.api.query<{ id: string; current: boolean }[]>("auth.devices", {});
    expect(devices.data.length).toBeGreaterThanOrEqual(2);
    expect(devices.data.filter((d) => d.current)).toHaveLength(1);
    fresh.token = viaRecovery.data.sessionId;
    expect((await fresh.query("auth.me", {})).error).toBeUndefined();
    await acct.api.call("auth.signOutOthers", {});
    expect((await fresh.query("auth.me", {})).error?.code).toBe("UNAUTHORIZED");

    const activity = await acct.api.query<{ what: string }[]>("auth.myActivity", { kind: "security" });
    expect(activity.data.some((a) => a.what === "Turned on two-step sign-in")).toBe(true);
    expect(activity.data.every((a) => a.what !== "Signed in")).toBe(true);
  }, 60_000);

  test("a push is refused while a token is written in the code; errors are plain words", async () => {
    const bot = (await acct!.api.call<{ id: string }>("projects.create", { name: "E2E token" })).data.id;
    try {
      await acct!.api.call("projects.writeFile", { id: bot, path: "bot.py", content: `TOKEN = "${["MTA0NTY3ODkwMTIzNDU2Nzg5MA", "GabcDE", "abcdefghijklmnopqrstuvwxyz0123"].join(".")}"\n` });
      const pushed = await acct!.api.call("git.commitAndPush", { id: bot, message: "x" });
      expect(pushed.error?.code).toBe("PRECONDITION_FAILED");
      expect(pushed.error?.message).toMatch(/bot\.py:1 has a Discord bot token/);
      const bad = await acct!.api.call("projects.update", { id: bot, memoryLimitMb: 5 });
      expect(bad.error?.message).toMatch(/^Check memoryLimitMb: /);
    } finally {
      await acct!.api.call("projects.delete", { id: bot });
    }
  });
});
