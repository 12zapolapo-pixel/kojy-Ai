/**
 * Kojy said a page works while its own last check of that page still showed
 * it broken (a video that won't play, an error on the page, failed requests).
 * The reply is held back once and Kojy is asked to fix it or say what fails.
 * OWNERSHIP: apps/runner/agent
 */

/** Tools whose output is a check of a bot's web page. */
export const PAGE_CHECK_TOOLS = new Set(["screenshot", "record_page"]);

/** ✗ lines about looks, not about something being broken (those don't make "it works" untrue). */
const COSMETIC = /hard to read|smaller than 12px|scrolls sideways|No <meta name="viewport">/;

/** The ✗ lines of a page check that say something is broken. */
export function brokenLines(check: string): string[] {
  return check.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("✗") && !COSMETIC.test(l));
}

const CLAIM = /\b(?:successfully (?:fixed|installed|configured|updated|added|cleaned|resolved|implemented|set up|restarted)|running (?:cleanly|smoothly|fine|properly|correctly|without (?:any )?errors)|(?:is|are) (?:now )?(?:up|running|live|online)|ready to (?:use|go)|all set|(?:is |are |now |all )?fixed|works(?: now| again| fine| perfectly| correctly)?|(?:is |are |now )working|working (?:now|again|fine|perfectly|correctly)|plays|(?:is |are |now )playing|loads (?:now|fine|correctly)|resolved|up and running|should (?:now )?work)\b/i;
const NEGATED = /\b(?:not|n't|never|no longer|still not)\s+(?:\w+\s+)?$/i;
const ADMITS = /\b(?:still (?:fails?|failing|broken|shows?|doesn't|does not|won't|can't|isn't|errors?)|(?:doesn't|does not|won't|will not|can't|cannot|isn't|is not|aren't|are not) (?:play|work|load|be played|be fixed|playing|working|loading)|(?:is |are |was |were |gets? )?blocked|fails? to (?:play|load)|not (?:fixed|playing|working|loading)|couldn't (?:fix|get))\b/i;

/** The reply says it works, and doesn't also say what still fails. */
export function claimsItWorks(reply: string): boolean {
  if (ADMITS.test(reply)) return false;
  const re = new RegExp(CLAIM.source, "gi");
  for (let m = re.exec(reply); m; m = re.exec(reply)) {
    if (!NEGATED.test(reply.slice(Math.max(0, m.index - 24), m.index))) return true;
  }
  return false;
}

/**
 * The note to send back when the reply says it works but the last page check
 * still shows it broken; null when the reply may go to the owner.
 */
export function pageClaimGate(lastCheck: string | null, reply: string): string | null {
  if (!lastCheck) return null;
  const broken = brokenLines(lastCheck);
  if (!broken.length || !claimsItWorks(reply)) return null;
  return "[app] Your reply says it works, but your last page check still shows it broken:\n" +
    broken.slice(0, 8).map((l) => l.slice(0, 400)).join("\n") +
    "\nEither fix that now and run the same check again until it comes back without these ✗ lines, or tell the owner plainly what still fails and why. " +
    "Never say it's fixed, working or playing while your own check shows it isn't.";
}

/** Tools that change the bot's code or setup. */
export const CHANGE_TOOLS = new Set(["edit_file", "multi_edit", "write_file", "append_file", "edit_lines", "replace_in_files", "rename_symbol", "move_file", "delete_file", "undo_changes", "restore_file", "format_code", "add_package", "update_packages", "set_entrypoint"]);
/** Tools whose output shows whether the changed bot works (running it, its logs, its tests, its page). */
export const CHECK_TOOLS = new Set(["bot_control", "get_logs", "wait_for_logs", "run_python", "run_command", "check_code", "test_in_room", "test_discord", "test_telegram", "run_saved_tests", "run_unit_tests", "test_commands", "call_function", "screenshot", "record_page", "report_card", "type_check", "lint_code", "safe_refactor", "trace_error"]);
const FAILED_STATUS = /\bStatus(?: now)?: (?:crashed|error|failed)\b[^\n]*/i;

/** What this request did, for the check on Kojy's final words. */
export interface WorkState { changed: boolean; checkedSinceChange: boolean; lastStatus: string | null }
export const newWorkState = (): WorkState => ({ changed: false, checkedSinceChange: false, lastStatus: null });

/** Notes one tool call (a bot_control stop isn't a check). */
export function noteTool(state: WorkState, name: string, args: Record<string, unknown>, output: string): void {
  if (CHANGE_TOOLS.has(name)) { state.changed = true; state.checkedSinceChange = false; }
  if (CHECK_TOOLS.has(name) && !(name === "bot_control" && args.action === "stop")) state.checkedSinceChange = true;
  if (name === "bot_control" || name === "get_logs" || name === "wait_for_logs") state.lastStatus = FAILED_STATUS.exec(output)?.[0] ?? null;
}

/**
 * The note to send back when the reply says it works but Kojy changed the code
 * and never ran or checked it since, or the bot's last status says it crashed;
 * null when the reply may go to the owner.
 */
export function workClaimGate(state: WorkState, reply: string): string | null {
  if (!claimsItWorks(reply)) return null;
  if (state.lastStatus) {
    return `[app] Your reply says it works, but the bot's last status says otherwise: "${state.lastStatus.slice(0, 200)}". ` +
      "Read the logs (get_logs), fix the cause and start it again, or tell the owner plainly what still fails. Never say it's working while it isn't.";
  }
  if (state.changed && !state.checkedSinceChange) {
    return "[app] Your reply says it works, but you haven't run or checked anything since your last change. " +
      "Check it now (restart the bot and read get_logs or wait_for_logs, run its tests, or screenshot its page), fix what fails, then reply with what you checked. " +
      "If you can't check it, say so instead of saying it works.";
  }
  return null;
}
