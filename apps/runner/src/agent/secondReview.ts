/**
 * Step 20: a second AI checks the work. After a bigger change, a different
 * provider than the one that wrote it reads the owner's request, the changes
 * and the checklist for that kind of bot, and lists only real problems. Kojy
 * then fixes what it agrees with and says why it skips the rest.
 * Off with KOJY_SECOND_REVIEW=off; KOJY_SECOND_REVIEW_MIN_LINES sets "bigger" (default 30 changed lines).
 * OWNERSHIP: apps/runner/src/agent
 */
import type { BotReport } from "@kojyai/shared/projects";
import { chat, providerCount, type ChatOptions, type ChatResult } from "./groq.js";
import { checklistText } from "./checklists.js";

export const SECOND_REVIEW_MIN_LINES = Number(process.env.KOJY_SECOND_REVIEW_MIN_LINES) || 30;
const MAX_DIFF_CHARS = 24_000;
const MAX_NOTES = 6;

/** Lines added or removed in a unified diff. */
export function changedLines(diff: string): number {
  return diff.split("\n").filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---)\s/.test(l)).length;
}

/** The reviewer's notes: one per "- " line; "NONE" (or nothing) is no notes. */
export function parseNotes(text: string): string[] {
  if (/^\s*none\b/i.test(text)) return [];
  return text.split("\n")
    .map((l) => l.trim().match(/^(?:[-*•]|\d+[.)])\s+(.+)$/)?.[1]?.trim() ?? "")
    .filter((l) => l.length > 8 && !/^none\b/i.test(l))
    .slice(0, MAX_NOTES);
}

const SYSTEM = "You review another AI's changes to a chat bot's code. List only real problems: a bug, a crash, something the owner asked for that is missing, or a checklist item the changed code gets wrong. " +
  "No style notes, no suggestions, nothing about code the change didn't touch. One short line each, starting with \"- \" and naming the file. If there are no real problems, answer only NONE.";

export interface SecondReview { label: string; notes: string[] }

export function shouldReview(diff: string | null | undefined): diff is string {
  return !!diff && process.env.KOJY_SECOND_REVIEW !== "off" && providerCount() >= 2 && changedLines(diff) >= SECOND_REVIEW_MIN_LINES;
}

export async function secondReview(p: {
  request: string; diff: string; platform: BotReport["platform"]; answeredBy: string; signal?: AbortSignal;
  chatFn?: (o: ChatOptions) => Promise<ChatResult>;
}): Promise<SecondReview> {
  const diff = p.diff.length > MAX_DIFF_CHARS ? `${p.diff.slice(0, MAX_DIFF_CHARS)}\n… (the rest of the changes are left out)` : p.diff;
  const res = await (p.chatFn ?? chat)({
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `The owner asked:\n${p.request.slice(0, 4000)}\n\nThe changes:\n${diff}\n\nChecklist for a ${p.platform === "other" ? "" : `${p.platform} `}bot:\n${checklistText(p.platform)}` },
    ],
    tools: [], job: "think", avoidProviders: [p.answeredBy], maxTokens: 1500,
    // A second opinion is a bonus: it never holds the owner up waiting for a resting AI.
    maxWaitMs: 0,
    ...(p.signal ? { signal: p.signal } : {}),
  });
  return { label: res.label ?? res.model, notes: parseNotes(res.message.content ?? "") };
}

/** What Kojy is told when the review has notes. */
export function secondReviewNote(r: SecondReview): string {
  return `[app] A second AI (${r.label}) reviewed the changes in this request and noted:\n${r.notes.map((n) => `- ${n}`).join("\n")}\n` +
    "Fix the ones you agree with, and test them. For each one you skip, say in one line why (it may be wrong). Then give your final answer.";
}
