/**
 * The whole path a user takes, on the real running stack with the scripted
 * fake AI: sign up → create a bot → Kojy writes and edits its code → Kojy's
 * checks pass → the bot runs and prints → it stops. Then Undo puts the code
 * back. Skips unless KOJY_E2E=1 and the stack answers (see vitest.e2e.config.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
