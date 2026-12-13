/**
 * Step 22: the console's Explain button. Two plain sentences about an error
 * line, from the cheapest AI (the "quick" job), without starting a task or
 * touching the chat.
 * OWNERSHIP: apps/runner/src/agent
 */
import { chat, AiUnavailableError } from "./groq.js";

const SYSTEM = "You explain an error from a chat bot's console to the bot's owner, who isn't a programmer. Answer in two plain sentences: what went wrong, and what would fix it (\"ask Kojy to …\" when it needs a code change). No code, no lists.";

export async function explainError(text: string): Promise<{ text?: string; error?: string }> {
  try {
    const r = await chat({
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: text.slice(0, 4000) }],
      tools: [], job: "quick", maxTokens: 300, maxWaitMs: 20_000,
    });
    const answer = (r.message.content ?? "").trim();
    return answer ? { text: answer } : { error: "Kojy had nothing to say about it." };
  } catch (err) {
    return { error: err instanceof AiUnavailableError ? err.message : "Kojy couldn't explain it right now." };
  }
}
