/**
 * The small "lite" AIs don't write code while a stronger one is set up: when
 * the strong ones are out, Kojy says when they're back instead of letting a
 * lite model half-do the job. A gateway with no balance rests for a day.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let server: http.Server;
let seen: string[] = [];
let strongOut = false;

const dailyQuota = JSON.stringify([{ error: { code: 429, message: "You exceeded your current quota", details: [
  { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }] },
  { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "7200s" },
] } }]);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { model } = JSON.parse(body || "{}") as { model: string };
      seen.push(model);
      if (model === "no-plan-model") { res.writeHead(429, { "content-type": "application/json", "x-ratelimit-limit-req-minute": "0", "x-ratelimit-remaining-req-minute": "0" }); res.end(JSON.stringify({ object: "error", message: "Rate limit exceeded", type: "rate_limited" })); return; }
      if (model === "paid-model") { res.writeHead(403, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { code: "insufficient_balance", message: "balance is zero, please deposit first" } })); return; }
      if (strongOut && model === "gemini-9-flash") { res.writeHead(429, { "content-type": "application/json" }); res.end(dailyQuota); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `hello from ${model}` } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.GEMINI_BASE_URL = base;
  process.env.AGENT_API_KEYS = "AQ.fake-key";
  delete process.env.AGENT_API_KEY;
  process.env.GEMINI_MODELS = "gemini-9-flash,gemini-9-flash-lite";
  process.env.GEMINI_QUICK_MODELS = ""; // no quick-only models unless a test adds them
  process.env.MISTRAL_QUICK_MODELS = "";
  delete process.env.GROQ_API_KEY;
  delete process.env.MISTRAL_API_KEY;
  delete process.env.AGENT_WEAK_FOR_CODE;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { seen = []; strongOut = false; });

async function load() {
  vi.resetModules();
  const ai = await import("../../../apps/runner/src/agent/groq.js");
  ai._resetAiStateForTests();
  return ai;
}
const ask = (ai: Awaited<ReturnType<typeof load>>, job: "think" | "work" | "quick") =>
  ai.chat({ messages: [{ role: "user", content: "hi" }], tools: [], job, maxWaitMs: 0 });

describe("weak AIs and code", () => {
  it("knows the small models", async () => {
    const { isWeakModel } = await load();
    for (const m of ["gemini-3.5-flash-lite", "gpt-oss-20b", "cohere/north-mini-code:free", "liquid/lfm-3-1.7b:free", "llama-3.1-8b-instant", "gpt-4o-mini", "nvidia/nemotron-3-nano-omni-30b-a3b"]) expect([m, isWeakModel(m)]).toEqual([m, true]);
    for (const m of ["gemini-3.6-flash", "gemini-3-flash-preview", "openai/gpt-oss-120b", "MiniMaxAI/MiniMax-M2.7", "codestral-latest", "z-ai/glm-5.3:free", "google/gemma-4-26b-a4b-it:free", "deepseek-ai/DeepSeek-V4-Flash-0731"]) expect([m, isWeakModel(m)]).toEqual([m, false]);
  });

  it("keeps lite models for titles and summaries, and uses them when nothing else is set up", async () => {
    const { lanesForCode } = await load();
    const lanes = [{ model: "gemini-3.6-flash" }, { model: "gemini-3.5-flash-lite" }];
    expect(lanesForCode(lanes, "work")).toEqual([{ model: "gemini-3.6-flash" }]);
    expect(lanesForCode(lanes, "think")).toEqual([{ model: "gemini-3.6-flash" }]);
    expect(lanesForCode(lanes, "quick")).toEqual(lanes);
    expect(lanesForCode([{ model: "gemini-3.5-flash-lite" }], "work")).toEqual([{ model: "gemini-3.5-flash-lite" }]);
  });

  it("says when the coding AI is back instead of handing the work to a lite model", async () => {
    const ai = await load();
    strongOut = true;
    await expect(ask(ai, "work")).rejects.toThrow(/back in about 2 h/);
    expect(seen).toEqual(["gemini-9-flash"]); // never the lite one
    expect((await ask(ai, "quick")).message.content).toBe("hello from gemini-9-flash-lite");
  });

  it("rests a gateway with no balance for a day, with the reason", async () => {
    process.env.OPENROUTER_API_KEY = "sk-or-fake";
    process.env.OPENROUTER_BASE_URL = process.env.GEMINI_BASE_URL;
    process.env.OPENROUTER_MODELS = "paid-model";
    process.env.AGENT_LANE_ORDER = "openrouter,gemini";
    try {
      const ai = await load();
      expect((await ask(ai, "work")).message.content).toBe("hello from gemini-9-flash");
      seen = [];
      await ask(ai, "work");
      expect(seen).toEqual(["gemini-9-flash"]); // the empty account isn't asked again
    } finally {
      delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_BASE_URL; delete process.env.OPENROUTER_MODELS; delete process.env.AGENT_LANE_ORDER;
    }
  });

  it("rests a model the plan gives 0 requests a minute for a day, not a minute", async () => {
    process.env.MISTRAL_API_KEY = "mstrl-fake";
    process.env.MISTRAL_BASE_URL = process.env.GEMINI_BASE_URL;
    process.env.MISTRAL_MODELS = "no-plan-model";
    process.env.MISTRAL_MIN_INTERVAL_MS = "0";
    try {
      const ai = await load();
      expect((await ask(ai, "think")).message.content).toBe("hello from gemini-9-flash");
      seen = [];
      await ask(ai, "think");
      expect(seen).toEqual(["gemini-9-flash"]);
    } finally {
      delete process.env.MISTRAL_API_KEY; delete process.env.MISTRAL_BASE_URL; delete process.env.MISTRAL_MODELS; delete process.env.MISTRAL_MIN_INTERVAL_MS;
    }
  });
  it("keeps quick-only models off code, and tries them first for quick jobs", async () => {
    const { lanesForCode, withQuick } = await load();
    expect(withQuick(["gemini-3.8-flash", "gemini-4-helium"], ["gemini-3.6-flash", "gemini-4-helium"])).toEqual([
      { model: "gemini-3.8-flash", quickOnly: false }, { model: "gemini-4-helium", quickOnly: false }, { model: "gemini-3.6-flash", quickOnly: true },
    ]);
    const code = { model: "gemini-3.8-flash", quickOnly: false };
    const quick = { model: "gemini-3.6-flash", quickOnly: true };
    expect(lanesForCode([code, quick], "work")).toEqual([code]);
    expect(lanesForCode([code, quick], "think")).toEqual([code]);
    expect(lanesForCode([code, quick], "quick")).toEqual([quick, code]);
    expect(lanesForCode([quick], "work")).toEqual([quick]); // nothing else set up
  });

  it("uses GEMINI_QUICK_MODELS for quick jobs and never for code", async () => {
    process.env.GEMINI_MODELS = "gemini-9-flash";
    process.env.GEMINI_QUICK_MODELS = "gemini-9-small";
    try {
      const ai = await load();
      expect((await ask(ai, "quick")).message.content).toBe("hello from gemini-9-small");
      strongOut = true;
      seen = [];
      await expect(ask(ai, "work")).rejects.toThrow(/back in about 2 h/);
      expect(seen).toEqual(["gemini-9-flash"]);
    } finally {
      process.env.GEMINI_MODELS = "gemini-9-flash,gemini-9-flash-lite"; process.env.GEMINI_QUICK_MODELS = "";
    }
  });

  it("with quick models set, every job keeps the chosen order", async () => {
    Object.assign(process.env, {
      GEMINI_MODELS: "gemini-9-flash,gemini-9-pro", GEMINI_QUICK_MODELS: "gemini-9-small",
      MISTRAL_API_KEY: "mstrl-fake", MISTRAL_MODELS: "codestral-latest", MISTRAL_QUICK_MODELS: "ministral-8b-latest", AGENT_LANE_ORDER: "gemini,mistral",
    });
    try {
      const { lanesFor, lanesForCode } = await load();
      const ids = (job: "think" | "work" | "quick") => lanesForCode(lanesFor(job), job).map((l) => l.id);
      expect(ids("work")).toEqual(["gemini:gemini-9-flash:0", "gemini:gemini-9-pro:0", "mistral:codestral-latest"]);
      expect(ids("think")).toEqual(ids("work"));
      expect(ids("quick").slice(0, 3)).toEqual(["gemini:gemini-9-small:0", "mistral:ministral-8b-latest", "gemini:gemini-9-flash:0"]);
    } finally {
      process.env.GEMINI_MODELS = "gemini-9-flash,gemini-9-flash-lite"; process.env.GEMINI_QUICK_MODELS = ""; process.env.MISTRAL_QUICK_MODELS = "";
      delete process.env.MISTRAL_API_KEY; delete process.env.MISTRAL_MODELS; delete process.env.AGENT_LANE_ORDER;
    }
  });
});
