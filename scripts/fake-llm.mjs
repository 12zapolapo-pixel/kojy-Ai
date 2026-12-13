#!/usr/bin/env node
/**
 * A scripted OpenAI-compatible "AI" for testing Kojy without a real model.
 *
 *   node scripts/fake-llm.mjs            (port FAKE_LLM_PORT, default 4000)
 *
 * Point KojyAI at it:  LITELLM_BASE_URL=http://127.0.0.1:4000/v1
 *                      LITELLM_API_KEY=sk-fake  LITELLM_MODELS=fake-model
 *                      AGENT_LANE_ORDER=litellm
 *
 * The owner's message must contain "SCRIPT " followed by a JSON array of steps:
 *   ["tool_name", {args}]   the AI calls that tool
 *   "text"                  the AI answers with that text
 * One step is played per AI call, counted by the AI's own replies since the
 * SCRIPT message; after the last step it repeats a final text answer (or says
 * "Done."). Without a script it answers "OK." (automatic fixes, summaries).
 *
 * FAKE_LLM_LOG=<file> appends every call (step played, last tool result) to
 * that file, to see what Kojy's tools answered.
 */

import http from "node:http";
import { appendFileSync } from "node:fs";

const PORT = Number(process.env.FAKE_LLM_PORT ?? 4000);
const LOG = process.env.FAKE_LLM_LOG ?? "";
let calls = 0;

const text = (content) => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

/** The steps in the newest SCRIPT message, and where that message is. */
export function findScript(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const c = text(m.content);
    if (m.role !== "user" || !c.includes("SCRIPT [")) continue;
    const rest = c.slice(c.indexOf("SCRIPT [") + 7);
    // The message may have more text after the JSON: try the longest prefix that parses.
    for (let end = rest.lastIndexOf("]"); end > 0; end = rest.lastIndexOf("]", end - 1)) {
      try {
        const steps = JSON.parse(rest.slice(0, end + 1));
        if (Array.isArray(steps)) return { at: i, steps };
      } catch { /* shorter */ }
    }
    return { at: i, steps: ["(the script isn't valid JSON)"] };
  }
  return null;
}

/** The chat completion answering one request. */
export function answer(body) {
  const messages = body.messages ?? [];
  const script = findScript(messages);
  let step = "OK.";
  if (script) {
    const played = messages.slice(script.at + 1).filter((m) => m.role === "assistant").length;
    // After the script: the last answer again (Kojy reviews its work once
    // before finishing and asks a second time), else "Done.".
    const last = script.steps.at(-1);
    step = script.steps[played] ?? (typeof last === "string" ? last : "Done.");
  }
  calls++;
  if (LOG) {
    const lastTool = messages.filter((m) => m.role === "tool").at(-1);
    appendFileSync(LOG, `\n===== call ${calls} model=${body.model} messages=${messages.length} tools=${(body.tools ?? []).length}\n`
      + (messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === "image_url")) ? "--- images: yes\n" : "")
      + `--- last user: ${(() => { const u = messages.filter((m) => m.role === "user").at(-1); const c = Array.isArray(u?.content) ? u.content.map((x) => x.text ?? "[image]").join(" ") : text(u?.content); return c.slice(0, 300).replace(/\s+/g, " "); })()}\n`
      + (lastTool ? `--- last tool result:\n${text(lastTool.content).slice(0, 4000)}\n` : "")
      + (script ? "" : `--- no SCRIPT in: ${messages.map((m) => `[${m.role}] ${text(m.content).slice(0, 200).replace(/\s+/g, " ")}`).join(" | ").slice(0, 1500)}\n`)
      + `--- step: ${JSON.stringify(step).slice(0, 500)}\n`);
  }
  const message = typeof step === "string"
    ? { role: "assistant", content: step }
    : { role: "assistant", content: null, tool_calls: [{ id: `call_${calls}`, type: "function", function: { name: step[0], arguments: JSON.stringify(step[1] ?? {}) } }] };
  return {
    id: `fake-${calls}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: body.model ?? "fake-model",
    choices: [{ index: 0, message, finish_reason: typeof step === "string" ? "stop" : "tool_calls" }],
    usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
  };
}

/** A whole answer as the pieces a streaming server sends. */
export function streamChunks(reply) {
  const m = reply.choices[0].message;
  const base = { id: reply.id, object: "chat.completion.chunk", created: reply.created, model: reply.model };
  const out = [];
  const text = m.content ?? "";
  for (let i = 0; i < text.length; i += 12) out.push({ ...base, choices: [{ index: 0, delta: { content: text.slice(i, i + 12) }, finish_reason: null }] });
  for (const [index, c] of (m.tool_calls ?? []).entries()) {
    const args = c.function.arguments;
    out.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, id: c.id, type: "function", function: { name: c.function.name, arguments: args.slice(0, 20) } }] }, finish_reason: null }] });
    for (let i = 20; i < args.length; i += 40) out.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(i, i + 40) } }] }, finish_reason: null }] });
  }
  out.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reply.choices[0].finish_reason }], usage: reply.usage });
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  http.createServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "fake-model", object: "model" }] }));
      return;
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let reply;
      try { reply = answer(JSON.parse(body || "{}")); }
      catch (err) { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: String(err) } })); return; }
      if (JSON.parse(body || "{}").stream) {
        // Streamed like the real servers: server-sent events, text in small pieces, tool calls as deltas.
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const chunk of streamChunks(reply)) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  }).listen(PORT, "127.0.0.1", () => console.log(`fake AI listening on http://127.0.0.1:${PORT}/v1`));
}
