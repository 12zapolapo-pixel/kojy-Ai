/**
 * Work log against a real Postgres (WORKLOG_TEST_DATABASE_URL). Creates only
 * the two tables it needs; skipped when no database is given, except in CI's
 * integration job, which sets REQUIRE_DB_TESTS so a missing database fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../../../packages/db/src/index.js";
import { projectMessages } from "../../../packages/db/src/schema.js";
import { recordWork, recentWork, runMemoryTool } from "../../../apps/runner/src/agent/workLog.js";
import { rowsWithRequest } from "../../../apps/runner/src/agent/requestRows.js";
import { taskMemory } from "../../../apps/runner/src/agent/taskMemory.js";

const URL = process.env.WORKLOG_TEST_DATABASE_URL ?? "";
if (!URL && process.env.REQUIRE_DB_TESTS === "true") throw new Error("REQUIRE_DB_TESTS is set but no WORKLOG_TEST_DATABASE_URL was given");
const test = URL ? it : it.skip;
let db: Database;
let pool: { end(): Promise<void> };
const thread = `project:${Date.now() % 100000}`;

beforeAll(async () => {
  if (!URL) return;
  ({ db, pool } = await createDb({ url: URL, max: 2, log: { info: () => undefined, warn: () => undefined } }));
  const raw = pool as unknown as { query(sql: string): Promise<unknown> };
  await raw.query(`CREATE TABLE IF NOT EXISTS project_messages (
    id serial PRIMARY KEY, thread varchar(64) DEFAULT '' NOT NULL, project_id integer NOT NULL,
    role varchar(16) NOT NULL, kind varchar(32) DEFAULT 'text' NOT NULL, content text DEFAULT '' NOT NULL,
    data jsonb, created_at timestamptz DEFAULT now() NOT NULL)`);
  const migration = readFileSync(path.resolve(__dirname, "../../../packages/db/migrations/0006_agent_work_log.sql"), "utf8");
  for (const stmt of migration.split("--> statement-breakpoint")) if (stmt.trim()) await raw.query(stmt);
});
afterAll(async () => { await pool?.end(); });

const add = (role: string, content: string, data: Record<string, unknown> | null = null, kind = "text") =>
  db.insert(projectMessages).values({ thread, projectId: 1, role, kind, content, data });

describe("work log in Postgres", () => {
  test("one row per request, updated as the request goes on", async () => {
    await add("user", "Add !tp for moderators");
    await add("assistant", "", { toolCalls: [{ id: "a", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "tp.py" }) } }] });
    await add("tool", "ok", { toolCallId: "a", name: "write_file", summary: "Wrote tp.py", ok: true }, "tool");
    await recordWork(db, thread, 1, "paused");
    await add("user", "continue");
    await add("assistant", "Done: !tp works and the test passes.");
    await recordWork(db, thread, 1, "done");
    const rows = await recentWork(db, thread);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ request: "Add !tp for moderators", status: "done", summary: "Done: !tp works and the test passes." });
    expect(rows[0]!.files).toEqual([{ path: "tp.py", change: "wrote" }]);
  });

  test("work_log finds requests by word and by file name", async () => {
    const byWord = await runMemoryTool("work_log", { query: "moderators" }, { db, thread });
    expect(byWord.output).toContain("Add !tp for moderators");
    const byFile = await runMemoryTool("work_log", { query: "tp.py" }, { db, thread });
    expect(byFile.output).toContain("wrote tp.py");
    const none = await runMemoryTool("work_log", { query: "dance" }, { db, thread });
    expect(none.output).toMatch(/No earlier requests mention/);
  });

  test("search_chat finds earlier messages, and % or _ are matched literally", async () => {
    await add("user", "Make the welcome say 100% fun");
    const hit = await runMemoryTool("search_chat", { query: "100%" }, { db, thread });
    expect(hit.output).toContain("100% fun");
    const literal = await runMemoryTool("search_chat", { query: "%" + "_" }, { db, thread });
    expect(literal.output).toMatch(/Nothing in this chat mentions/);
  });

  test("other chats' logs are never returned", async () => {
    const other = await runMemoryTool("work_log", {}, { db, thread: "project:999999" });
    expect(other.output).toMatch(/No earlier requests/);
  });

  test("a long request (hundreds of steps) isn't forgotten: the owner's words, the checklist and the first files stay", async () => {
    const long = `project:${(Date.now() % 100000) + 200000}`;
    const put = (rows: { role: string; content?: string; kind?: string; data?: Record<string, unknown> }[]) =>
      db.insert(projectMessages).values(rows.map((r) => ({ thread: long, projectId: 1, role: r.role, kind: r.kind ?? "text", content: r.content ?? "", data: r.data ?? null })));
    const step = (id: string, path: string) => [
      { role: "assistant", data: { toolCalls: [{ id, type: "function", function: { name: "write_file", arguments: JSON.stringify({ path }) } }] } },
      { role: "tool", kind: "tool", content: "ok", data: { toolCallId: id, name: "write_file", summary: `Wrote ${path}`, ok: true } },
    ];
    await put([{ role: "user", content: "An older request" }, { role: "user", content: "Redesign it like Adobe" }, { role: "assistant", kind: "todo", content: "list" }, ...step("first", "app/first.js")]);
    await recordWork(db, long, 1, "in_progress");
    await put(Array.from({ length: 260 }, (_, i) => step(`s${i}`, `app/f${i % 7}.js`)).flat());
    // "continue" and app notes in between don't count as the request.
    await put([{ role: "user", content: "continue" }, { role: "user", kind: "event", content: "Secrets saved" }, ...step("last", "app/last.js")]);

    const { rows, outOfView } = await rowsWithRequest(db, long, 300);
    expect(outOfView).toBe(true);
    expect(rows).toHaveLength(302);
    expect(rows[0]).toMatchObject({ role: "user", content: "Redesign it like Adobe" });
    expect(rows[1]!.kind).toBe("todo");
    expect(taskMemory(rows).task).toBe("Redesign it like Adobe");

    await recordWork(db, long, 1, "done");
    const log = await recentWork(db, long);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ request: "Redesign it like Adobe", status: "done" });
    const files = log[0]!.files.map((f) => f.path);
    expect(files[0]).toBe("app/first.js");
    expect(files[files.length - 1]).toBe("app/last.js");
    expect(new Set(files).size).toBe(files.length);
  });

  test("a short chat is read as it is", async () => {
    const { rows, outOfView } = await rowsWithRequest(db, thread, 300);
    expect(outOfView).toBe(false);
    expect(rows[0]!.content).toBe("Add !tp for moderators");
  });
});
