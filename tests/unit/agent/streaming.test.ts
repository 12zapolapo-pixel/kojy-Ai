/**
 * Step 17: answers stream in as they're written. The stream reader puts the
 * pieces back together into the same answer a whole response gives.
 */
import { describe, expect, it } from "vitest";
import { readStream } from "../../../apps/runner/src/agent/groq.js";
// @ts-expect-error — a plain .mjs script without types
import { answer, streamChunks } from "../../../scripts/fake-llm.mjs";

function sse(lines: string[], splitEvery = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(lines.join(""));
  let at = 0;
  return new ReadableStream({
    pull(c) {
      if (at >= bytes.length) { c.close(); return; }
      c.enqueue(bytes.slice(at, at + splitEvery)); // pieces cut anywhere, even inside a line or a character
      at += splitEvery;
    },
  });
}

describe("readStream", () => {
  it("puts text pieces together and reports the text so far", async () => {
    const seen: string[] = [];
    const r = await readStream(sse([
      'data: {"choices":[{"delta":{"content":"Héllo"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" there"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
      "data: [DONE]\n\n",
    ]), (t) => seen.push(t));
    expect(r.choices?.[0]?.message?.content).toBe("Héllo there");
    expect(r.choices?.[0]?.finish_reason).toBe("stop");
    expect(r.usage).toEqual({ prompt_tokens: 5, completion_tokens: 2 });
    expect(seen).toEqual(["Héllo", "Héllo there"]);
  });

  it("keeps Gemini's thought signature on a streamed tool call", async () => {
    const r = await readStream(sse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"read_file","arguments":"{}"},"extra_content":{"google":{"thought_signature":"SIG=="}}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"b","type":"function","function":{"name":"get_logs","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    const calls = r.choices?.[0]?.message?.tool_calls as { extra_content?: unknown }[];
    expect(calls[0]?.extra_content).toEqual({ google: { thought_signature: "SIG==" } });
    expect(calls[1]).not.toHaveProperty("extra_content");
  });

  it("puts tool calls together from their pieces, by index", async () => {
    const r = await readStream(sse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"b","function":{"name":"get_logs","arguments":"{}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"bot.py\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    ]));
    expect(r.choices?.[0]?.message?.tool_calls).toEqual([
      { id: "a", type: "function", function: { name: "read_file", arguments: '{"path":"bot.py"}' } },
      { id: "b", type: "function", function: { name: "get_logs", arguments: "{}" } },
    ]);
  });

  it("leaves thinking out of the text so far, like a whole answer", async () => {
    const seen: string[] = [];
    await readStream(sse(['data: {"choices":[{"delta":{"content":"<think>hmm"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"</think>Done."}}]}\n\n']), (t) => seen.push(t));
    expect(seen.at(-1)).toBe("Done.");
    expect(seen.join("")).not.toContain("hmm");
  });

  it("the fake AI's stream gives back exactly its whole answer", async () => {
    const whole = answer({ messages: [{ role: "user", content: 'SCRIPT [["write_file", {"path": "a.py", "content": "print(1)\\n# a longer line to split in pieces"}], "All done, it works."]' }] });
    const lines = streamChunks(whole).map((c: unknown) => `data: ${JSON.stringify(c)}\n\n`);
    const r = await readStream(sse(lines, 13));
    expect(r.choices?.[0]?.message?.tool_calls).toEqual(whole.choices[0].message.tool_calls);
  });
});
