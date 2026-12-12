/**
 * Talking to a running KojyAI (API + runner + scripts/fake-llm.mjs) from tests.
 * OWNERSHIP: tests/helpers
 *
 * Used by tests/integration (API only) and tests/e2e (the whole stack). The
 * API address is API_TEST_URL, else http://localhost:$API_PORT (3001).
 */

import pg from "pg";
import { Redis } from "ioredis";

export const apiUrl = () => process.env.API_TEST_URL ?? `http://localhost:${process.env.API_PORT ?? 3001}`;

export interface CallResult<T = any> { data: T; error?: { message: string; code: string } }

export class ApiClient {
  token = "";

  async call<T = any>(procedure: string, input?: unknown, kind: "mutation" | "query" = "mutation"): Promise<CallResult<T>> {
    const headers = { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) };
    const res = kind === "query"
      ? await fetch(`${apiUrl()}/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`, { headers })
      : await fetch(`${apiUrl()}/trpc/${procedure}`, { method: "POST", headers, body: JSON.stringify({ json: input }) });
    const body = await res.json() as { result?: { data: { json: T } }; error?: { json: { message: string; data: { code: string } } } };
    if (body.error) return { data: undefined as T, error: { message: body.error.json.message, code: body.error.json.data.code } };
    return { data: body.result!.data.json };
  }

  query<T = any>(procedure: string, input?: unknown) { return this.call<T>(procedure, input, "query"); }
}

/**
 * A fresh signed-in account (verified straight in the database, made an
 * admin so the Status page works). Returns the client and a cleanup.
 */
export async function testAccount(prefix: string): Promise<{ api: ApiClient; email: string; db: pg.Client; cleanup: () => Promise<void> }> {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await resetAuthLimits();
  const api = new ApiClient();
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const email = `${prefix}-${stamp}@kojyai-test.com`;
  const password = "SecureTestPass!99";
  const reg = await api.call("auth.register", { email, username: `${prefix.replace(/[^a-z]/g, "").slice(0, 10)}${stamp.slice(-8)}`, password });
  if (reg.error) throw new Error(`register: ${reg.error.message}`);
  await db.query("update users set status = 'active', role = 'superadmin' where email = $1", [email]);
  const login = await api.call<{ sessionId: string }>("auth.login", { email, password });
  if (login.error) throw new Error(`login: ${login.error.message}`);
  api.token = login.data.sessionId;
  const cleanup = async () => {
    await removeAccount(db, email);
    await db.end();
  };
  return { api, email, db, cleanup };
}

/** Deletes a test account and its team (its bots should be deleted first, through the API). */
export async function removeAccount(db: pg.Client, email: string): Promise<void> {
  const u = await db.query<{ id: number }>("select id from users where email = $1", [email]);
  const id = u.rows[0]?.id;
  if (!id) return;
  for (const q of ["delete from sessions where user_id = $1", "delete from org_members where user_id = $1", "delete from organizations where owner_id = $1", "delete from users where id = $1"]) {
    await db.query(q, [id]).catch(() => undefined);
  }
}

/** Clears the per-address sign-up and sign-in limits (test runs sign up many accounts from one address). */
export async function resetAuthLimits(): Promise<void> {
  if (!process.env.REDIS_URL) return;
  const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    for (const pattern of ["rl:auth:*", "rl:api:anon:*"]) {
      const keys = await redis.keys(pattern);
      if (keys.length) await redis.del(...keys);
    }
  } catch { /* no Redis: the limits stay */ } finally {
    redis.disconnect();
  }
}

export interface ChatMessage { id: number; role: string; kind: string; content: string; summary: string | null; ok: boolean | null; tool: string | null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until Kojy is idle on this bot (or `timeoutMs` passes). */
export async function kojyIdle(api: ApiClient, projectId: string, timeoutMs = 90_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  let seenWorking = false;
  for (let i = 0; Date.now() < until; i++) {
    const r = await api.query<{ agentState: string }>("projects.get", { id: projectId });
    if (r.data?.agentState === "working") seenWorking = true;
    // The runner may take a moment to pick the message up: idle counts after it worked, or after 4s.
    if (r.data && r.data.agentState !== "working" && (seenWorking || i >= 8)) return;
    await sleep(500);
  }
  throw new Error(`Kojy was still working after ${timeoutMs / 1000}s`);
}

/** Every message after `afterId`. */
/** Waits for Kojy's own first answer in a new bot's chat (bots made from a template get an introduction). */
export async function introDone(api: ApiClient, projectId: string, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const [p, m] = await Promise.all([api.query<{ agentState: string }>("projects.get", { id: projectId }), messagesAfter(api, projectId, 0)]);
    if (p.data?.agentState !== "working" && m.some((x) => x.role === "assistant" && x.kind === "text")) return;
    await sleep(500);
  }
  throw new Error(`Kojy's introduction wasn't done after ${timeoutMs / 1000}s`);
}

export async function messagesAfter(api: ApiClient, projectId: string, afterId: number): Promise<ChatMessage[]> {
  const r = await api.query<{ messages: ChatMessage[] }>("projects.chatList", { id: projectId, afterId });
  if (r.error) throw new Error(r.error.message);
  return r.data.messages;
}

/** The newest message id in the bot's chat (0 when empty). */
export async function lastMessageId(api: ApiClient, projectId: string): Promise<number> {
  const r = await api.query<{ lastId: number; messages: ChatMessage[] }>("projects.chatList", { id: projectId });
  return r.data.messages.at(-1)?.id ?? 0;
}

/**
 * Sends Kojy a script for the fake AI (scripts/fake-llm.mjs) and returns
 * what each tool answered, in order, plus Kojy's final reply.
 */
export async function runScript(api: ApiClient, projectId: string, steps: unknown[], timeoutMs = 120_000): Promise<{ tools: ChatMessage[]; reply: string; all: ChatMessage[] }> {
  const before = await lastMessageId(api, projectId);
  const sent = await api.call("projects.chatSend", { id: projectId, text: `SCRIPT ${JSON.stringify(steps)}` });
  if (sent.error) throw new Error(sent.error.message);
  await kojyIdle(api, projectId, timeoutMs);
  const all = await messagesAfter(api, projectId, before);
  return {
    tools: all.filter((m) => m.role === "tool"),
    reply: all.filter((m) => m.role === "assistant" && m.kind === "text").at(-1)?.content ?? "",
    all,
  };
}

/** Whether to run whole-stack tests: false (skip) without KOJY_E2E; with it, throws if the API is down. */
export async function stackUp(): Promise<boolean> {
  if (!process.env.KOJY_E2E) return false;
  // Asked for (KOJY_E2E=1, as in CI): a missing stack fails instead of skipping.
  if (!process.env.DATABASE_URL) throw new Error("KOJY_E2E is set but DATABASE_URL isn't");
  const res = await fetch(`${apiUrl()}/health`).catch((e: Error) => { throw new Error(`KOJY_E2E is set but the API at ${apiUrl()} doesn't answer: ${e.message}`); });
  if (!res.ok) throw new Error(`KOJY_E2E is set but ${apiUrl()}/health answered ${res.status}`);
  return true;
}
