/**
 * Kojy's conversation plumbing, apart from the Agent class: which stored
 * messages go back to the AI, pairing tool calls with their results, which
 * tools it sees each step, checking a tool call's arguments, and the review
 * note at the end of a request. Pure functions, unit-tested directly.
 * Step 42: moved out of agent.ts (agent.ts re-exports them).
 * OWNERSHIP: apps/runner/src/agent
 */
import type { ChatMessage, ToolSpec } from "./groq.js";
import { changesSince } from "./codeTools.js";
import { groupsFor, selectTools } from "./toolsets.js";
import type { ToolResult } from "./tools.js";
import { AUTOMATED_KINDS } from "./autoFix.js";

/** Attempts on the same bug are spaced out only while the last one was this recent. */
export const RETRY_SPACING_WINDOW_MS = 2 * 3600_000;

/**
 * How long the next automatic fix of the same bug waits after `attempts`
 * that didn't fix it: 2, 5, 15, 30 minutes, then hourly. It never stops trying.
 */
export function retrySpacingMs(attempts: number): number {
  return ([2, 5, 15, 30][attempts - 1] ?? 60) * 60_000;
}

/**
 * The chat rows sent as history: the newest 80 — or, for an automatic fix,
 * only its own request and steps (earlier work is in the work log and the
 * task notes): a crash fix needs the crash, not the owner's last chat, and a
 * small request fits every AI, the free ones too. `requestAt` = the index of
 * the current request in `stored` (oldest first).
 */
export function historyRows<T extends { kind: string }>(stored: T[], requestAt: number): T[] {
  const request = stored[requestAt];
  if (request && AUTOMATED_KINDS.has(request.kind)) return stored.slice(requestAt).slice(-80);
  return stored.slice(-80);
}

/**
 * Turn order every AI accepts. The history starts with a user turn: Gemini
 * refuses a chat that opens with a tool call ("function call turn comes
 * immediately after a user turn or after a function response turn"), which
 * the history window can start on. Two assistant turns in a row (an app note,
 * then a step) become one.
 */
export function normalizeTurns(msgs: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of msgs) {
    if (!out.length && m.role !== "user") {
      if (m.role === "tool") continue; // a result whose call is out of view
      out.push({ role: "user", content: "[app] (Earlier messages of this chat are left out here; the notes above say what was asked and done.)" });
    }
    const last = out[out.length - 1];
    if (last && last.role === "assistant" && !last.tool_calls?.length && m.role === "assistant") {
      out[out.length - 1] = { ...m, content: [last.content, m.content].filter((c) => c?.trim()).join("\n\n") || null };
      continue;
    }
    out.push(m);
  }
  return out;
}

/**
 * The tools for one step of a bot's chat: the core set, the groups the
 * owner's last two messages are about (so "continue" or "yes do it" keeps
 * them), groups loaded with load_tools, and every tool already called in the
 * history this step sees.
 */
export function toolsForStep(all: ToolSpec[], history: ChatMessage[], loaded: Set<string>, kind: "new" | "highrise" | "program" = "new"): ToolSpec[] {
  const asked = history.filter((m) => m.role === "user" && typeof m.content === "string" && !m.content.startsWith("[app]")).slice(-2).map((m) => m.content as string).join("\n");
  const used = history.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []).map((c) => c.function.name) : []));
  // A Highrise bot never needs the fake Discord, nor a Discord bot the fake Highrise room (unless asked for).
  const skip = kind === "highrise" ? ["test_discord", "test_telegram"] : kind === "program" ? ["test_in_room"] : [];
  // A picture in the conversation (new or earlier) always brings the tool that looks at it.
  const withPicture = history.some((m) => m.role === "user" && (m.images?.length || (typeof m.content === "string" && /📷|\(see the attached file\)/.test(m.content))));
  return selectTools(all, withPicture ? [...groupsFor(asked), "see"] : groupsFor(asked), used, skip, loaded);
}

/**
 * Every tool call must be answered right after it, so: results move up next
 * to their call, a message the owner sent mid-step moves after the results,
 * and a call left unanswered (runner restarted mid-step) is dropped.
 */
export function pairToolCalls(msgs: ChatMessage[]): ChatMessage[] {
  const results = new Map<string, ChatMessage>();
  for (const m of msgs) if (m.role === "tool" && m.tool_call_id) results.set(m.tool_call_id, m);
  const out: ChatMessage[] = [];
  for (const m of msgs) {
    if (m.role === "tool") continue;
    if (m.role === "assistant" && m.tool_calls?.length) {
      const answered = m.tool_calls.filter((c) => results.has(c.id));
      if (!answered.length) { if (m.content) out.push({ role: "assistant", content: m.content }); continue; }
      out.push({ ...m, tool_calls: answered });
      for (const c of answered) out.push(results.get(c.id)!);
      continue;
    }
    out.push(m);
  }
  return out;
}

export function shrinkArgs(json: string): string {
  try {
    const args = JSON.parse(json) as Record<string, unknown>;
    for (const [k, v] of Object.entries(args)) if (typeof v === "string" && v.length > 200) args[k] = `${v.slice(0, 120)}… (${v.length} chars)`;
    return JSON.stringify(args);
  } catch { return "{}"; }
}

export function describeCall(name: string, args: Record<string, unknown>): string {
  const p = typeof args.path === "string" ? ` ${args.path}` : "";
  switch (name) {
    case "read_file": return `Reading${p}…`;
    case "edit_file": case "write_file": case "multi_edit": case "append_file": return `Editing${p}…`;
    case "move_file": return "Moving a file…";
    case "undo_changes": return "Undoing my changes…";
    case "run_python": return "Running a Python script…";
    case "fetch_url": return `Reading ${typeof args.url === "string" ? args.url.replace(/^https?:\/\//, "").slice(0, 40) : "a web page"}…`;
    case "update_todo": return "Updating the checklist…";
    case "screenshot": return "Opening the page in a browser…";
    case "record_page": return "Recording the page…";
    case "render_video": return args.preview === true ? "Rendering a draft video…" : "Rendering the video frame by frame…";
    case "video_kit": return "Setting up the video toolkit…";
    case "video_frames": return "Looking at frames of the video…";
    case "design_direction": return "Choosing a design direction…";
    case "image_search": return `Searching pictures: ${typeof args.query === "string" ? args.query.slice(0, 40) : ""}…`;
    case "download_image": return "Downloading a picture…";
    case "view_image": return "Looking at a picture…";
    case "check_images": return "Checking every picture on the pages…";
    case "github_search": return `Searching GitHub: ${typeof args.query === "string" ? args.query.slice(0, 40) : ""}…`;
    case "github_read": return `Reading ${typeof args.repo === "string" ? args.repo.replace(/^https?:\/\/github\.com\//, "").slice(0, 40) : "a repository"} on GitHub…`;
    case "work_on_bot": return `Handing it to ${String(args.bot ?? "the bot")}'s chat…`;
    case "search_code": return "Searching the code…";
    case "list_commands": return "Listing the bot's commands…";
    case "test_commands": return "Trying every command…";
    case "safe_refactor": return "Testing every command before and after…";
    case "update_packages": return "Trying newer package versions, testing before and after…";
    case "connect_radio": return "Connecting the bot to KojyAI's radio…";
    case "report_card": return "Checking everything (report card)…";
    case "outline_file": return `Outlining${p}…`;
    case "find_symbol": return `Finding ${typeof args.name === "string" ? args.name.slice(0, 40) : "a name"} in the code…`;
    case "inspect_package": return `Looking up ${typeof args.target === "string" ? args.target.slice(0, 40) : "a library"}…`;
    case "show_changes": return "Looking at what changed…";
    case "replace_in_files": return "Replacing across files…";
    case "edit_lines": return `Editing${p}…`;
    case "rename_symbol": return `Renaming ${typeof args.old_name === "string" ? args.old_name.slice(0, 30) : "a name"}…`;
    case "trace_error": return "Reading the newest error…";
    case "run_unit_tests": return "Running the unit tests…";
    case "add_package": return `Adding ${typeof args.name === "string" ? args.name.slice(0, 30) : "a package"}…`;
    case "restore_file": return `Restoring${p}…`;
    case "format_code": return "Tidying the code…";
    case "modify_data": return args.restore === true ? "Restoring the bot's data…" : "Changing the bot's data…";
    case "wait_for_logs": return "Waiting for the bot…";
    case "http_request": return `Calling ${typeof args.url === "string" ? args.url.replace(/^https?:\/\//, "").slice(0, 40) : "an API"}…`;
    case "lint_code": return "Reviewing the code…";
    case "call_function": return `Calling ${typeof args.function === "string" ? args.function.slice(0, 40) : "a function"}…`;
    case "profile_code": return "Profiling…";
    case "benchmark": return "Timing it…";
    case "code_metrics": return "Measuring the code…";
    case "type_check": return "Checking types…";
    case "optimize_query": return args.create_index === true ? "Adding database indexes…" : "Checking the database queries…";
    case "bot_resources": return "Measuring the bot's CPU and memory…";
    case "load_tools": return "Loading more tools…";
    case "web_search": return `Searching the web for ${typeof args.query === "string" ? `“${args.query.slice(0, 40)}”` : "it"}…`;
    case "run_command": return `Running ${typeof args.command === "string" ? `\`${args.command.slice(0, 50)}\`` : "a command"}…`;
    case "git": return typeof args.action === "string" && args.action.includes("push") ? "Pushing to GitHub…" : "Working with git…";
    case "check_code": return "Checking the code (may install packages)…";
    case "test_in_room": return "Testing in a fake room…";
    case "run_saved_tests": return "Running the saved tests…";
    case "save_test": return "Saving the test…";
    case "test_secrets": return "Testing secrets…";
    case "discord_check": return "Checking the bot with Discord…";
    case "bot_control": return `${String(args.action ?? "")} the bot…`;
    case "list_bots": return "Looking at your bots…";
    case "analytics": case "room_activity": return "Checking the numbers…";
    case "query_data": return "Looking at the bot's data…";
    case "server_status": return "Checking the server…";
    case "test_script": return "Testing the script…";
    case "write_script": return `Writing ${String(args.name ?? "a script")}…`;
    case "convert_to_python": return "Starting the Python version…";
    case "create_bot": return `Creating ${String(args.name ?? "a bot")}…`;
    case "propose_plan": return "Writing a plan…";
    case "control_bot": return `${String(args.action ?? "")} ${String(args.bot ?? "")}…`;
    default: return "Working…";
  }
}


/** The summary of a tool call an automatic fix refused. */
export const AUTOMATIC_REFUSAL_SUMMARY = "Not allowed in an automatic fix";
/** What such a refusal says in the history of a later owner request. */
export const AUTOMATIC_LIMIT_NOTE = "(Refused by the limits of an automatic crash fix. Those limits don't apply now: the owner is asking, and every tool works.)";
/** Tools whose arguments carry file contents. */
export const BIG_ARG_TOOLS = new Set(["write_file", "append_file", "edit_file", "multi_edit", "run_python", "run_command", "replace_in_files", "edit_lines", "http_request", "call_function", "benchmark", "profile_code"]);
/** Tools that write files: a cut-off call to one is written in parts instead. */
const WRITE_TOOLS = new Set(["write_file", "append_file", "edit_file", "multi_edit", "edit_lines"]);

/** A tool call's arguments as an object (a ```json fence around them is fine), or null when they aren't one. */
export function parseToolArguments(raw: string): Record<string, unknown> | null {
  const text = (raw || "").trim() || "{}";
  for (const candidate of [text, text.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1")]) {
    try {
      const v = JSON.parse(candidate) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch { /* next */ }
  }
  return null;
}

/**
 * Why a call's arguments can't be used: cut off (the answer hit its output
 * limit) or not JSON. Nothing is run; the model is told how to do it instead.
 */
export function badArguments(name: string, raw: string, truncated: boolean, outputLimit: number): ToolResult {
  if (truncated) {
    const part = Math.max(2000, Math.floor(outputLimit * 2.5));
    return {
      ok: false,
      summary: `${name} was cut off (too long for one answer) — nothing was run`,
      output: `Your ${name} call was cut off after ${raw.length} characters: one answer can only be about ${outputLimit} tokens long, so its arguments never finished. Nothing was run and no file was changed.\n` +
        (WRITE_TOOLS.has(name)
          ? `Write it in parts instead: write_file with the first part (under ~${part} characters), then append_file with each next part (each under ~${part} characters). To change an existing file, edit only the lines that change (edit_file or multi_edit).`
          : "Split the work into several shorter calls."),
    };
  }
  return {
    ok: false,
    summary: `${name}: the arguments weren't valid JSON — nothing was run`,
    output: `The arguments of your ${name} call weren't a valid JSON object (${raw.length} characters${raw ? `, ending with ${JSON.stringify(raw.slice(-60))}` : ""}). Nothing was run. Call it again with valid JSON arguments.`,
  };
}

/** Text arguments that may be empty (an empty file, deleting text). */
const MAY_BE_EMPTY = new Set(["content", "new_text", "message", "query", "folder", "first_line", "replace"]);

/** A call missing required arguments (it would only fail with a confusing error), or null when it has them all. */
export function missingArguments(spec: ToolSpec | undefined, args: Record<string, unknown>): ToolResult | null {
  if (!spec) return null;
  const params = spec.function.parameters as { required?: string[]; properties?: Record<string, { type?: string }> };
  const missing = (params.required ?? []).filter((k) => {
    const v = args[k];
    if (v === undefined || v === null) return true;
    return params.properties?.[k]?.type === "string" && (typeof v !== "string" || (!v.trim() && !MAY_BE_EMPTY.has(k)));
  });
  if (!missing.length) return null;
  const name = spec.function.name;
  return {
    ok: false,
    summary: `${name}: missing ${missing.join(", ")} — nothing was run`,
    output: `${name} needs ${(params.required ?? []).join(", ")}; this call had no usable ${missing.join(", ")}. Nothing was run. Call it again with every required argument.`,
  };
}

/** A file the owner sent with a message (stored by the API's chatSend). */
export type Attachment = { kind: "image" | "text"; name: string; mime?: string; data: string };

/** Said before the owner's request is called done (the changes follow). */
export const REVIEW_NOTE = "[app] Before you finish, review what you changed in this request (below) like a careful reviewer: a bug, a case you missed (None, empty, a wrong type, a user who isn't there), something left half-done, a name that doesn't exist, a change you didn't test. " +
  "If you find a problem, fix it now with the tools and test again. If it's all good, reply with your final short summary for the owner — don't mention this review.\n";

/** What changed since the request's undo point, as diffs from then to now, for the review (null when nothing). */
export function reviewText(uuid: string, snapshotId: string): string | null {
  return changesSince(uuid, snapshotId);
}
