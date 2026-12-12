/**
 * A bot's commands, found by reading its code (codeintel.py commands: nothing
 * runs). Used by Kojy's list_commands, the automatic command tests, the
 * report card and the test room.
 * OWNERSHIP: packages/shared/src/projects
 */

export type CommandKind =
  /** Discord application (slash) command. */
  | "slash"
  /** Discord prefix command (!ping). */
  | "prefix"
  /** Discord hybrid: both /name and !name. */
  | "hybrid"
  /** Discord command read by hand in on_message. */
  | "message"
  /** Highrise chat command (!daily). */
  | "chat"
  /** Telegram /command. */
  | "telegram";

export interface CommandOption {
  name: string;
  /** str, int, Member, choice… as written in the code. */
  type: string;
  required: boolean;
  choices?: string[];
  /** What the bot receives for each choice, when it isn't the name shown. */
  values?: string[];
  description?: string;
  /** *args: takes the rest of the line. */
  rest?: boolean;
}

export interface BotCommand {
  /** As typed: "/giveaways start", "!daily". */
  name: string;
  kind: CommandKind;
  file: string;
  line: number;
  description: string | null;
  options: CommandOption[];
  /** Chat commands: takes text after the name. */
  args?: boolean;
  /** Chat commands: as the bot's own help shows it ("!give <name> <amount>"). */
  usage?: string;
  /** Only the owner, admins or people with a permission can use it. */
  restricted?: boolean;
  /** Hybrid commands: the prefix form too. */
  also?: string;
  aliases?: string[];
}

export interface BotCommands {
  platform: "discord" | "highrise" | "telegram" | null;
  /** Discord prefix commands' prefix. */
  prefix: string | null;
  commands: BotCommand[];
}

/** One line for a command: "/pay member:Member amount:int", "!give <name> <amount> (owner only)". */
export function commandLine(c: BotCommand): string {
  const opts = c.options.map((o) => `${o.required ? "" : "["}${o.name}:${o.choices?.length ? o.choices.join("|") : o.type}${o.required ? "" : "]"}`);
  const shown = c.usage ?? [c.name, ...opts].join(" ") + (c.args && !c.usage ? " …" : "");
  const extras = [
    c.also ? `also ${c.also}` : "",
    c.aliases?.length ? `aliases ${c.aliases.join(", ")}` : "",
    c.restricted ? "restricted" : "",
  ].filter(Boolean);
  return `${shown}${extras.length ? ` (${extras.join("; ")})` : ""} — ${c.file}:${c.line}${c.description ? ` — ${c.description}` : ""}`;
}

const KIND_TITLE: Record<CommandKind, string> = {
  slash: "Slash commands", hybrid: "Hybrid commands (slash and prefix)", prefix: "Prefix commands",
  message: "Commands read in on_message", chat: "Chat commands", telegram: "Telegram commands",
};

/** The whole list as text, grouped by kind. */
export function describeCommands(list: BotCommands): string {
  if (!list.commands.length) return "No commands found in the code.";
  const order: CommandKind[] = ["slash", "hybrid", "prefix", "message", "chat", "telegram"];
  const parts = [`${list.commands.length} command${list.commands.length === 1 ? "" : "s"}${list.platform ? ` (${list.platform})` : ""}:`];
  for (const kind of order) {
    const of = list.commands.filter((c) => c.kind === kind);
    if (of.length) parts.push(`${KIND_TITLE[kind]} (${of.length}):\n${of.map((c) => `- ${commandLine(c)}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

// ─── Automatic command tests (step 14) ───────────────────────────────────────

/**
 * passed: answered without an error · failed: an error · no_answer: did
 * nothing (or never answered the interaction) · untestable: needs what the
 * fake room/server can't give (voice, the internet) · not_run: the bot
 * stopped before it got there.
 */
export type CommandVerdict = "passed" | "failed" | "no_answer" | "untestable" | "not_run";

export interface CommandTestResult {
  name: string;
  kind: CommandKind;
  verdict: CommandVerdict;
  /** What was sent: "/pay member:amy amount:1", "!give amy 1". */
  sent: string;
  /** What the bot said or did (first few). */
  replies: string[];
  /** The error, or why it couldn't be tested. */
  problem: string | null;
  file: string;
  line: number;
}

export interface CommandTestReport {
  at: number;
  platform: BotCommands["platform"];
  /** The bot didn't start in the fake room/server at all. */
  startProblem: string | null;
  results: CommandTestResult[];
  counts: Record<CommandVerdict, number>;
}

export function countVerdicts(results: CommandTestResult[]): Record<CommandVerdict, number> {
  const counts: Record<CommandVerdict, number> = { passed: 0, failed: 0, no_answer: 0, untestable: 0, not_run: 0 };
  for (const r of results) counts[r.verdict]++;
  return counts;
}

const VERDICT_MARK: Record<CommandVerdict, string> = { passed: "✅", failed: "❌", no_answer: "⚠ no answer", untestable: "— not testable here", not_run: "— not run" };

/** The report as text: a count line, then every command that didn't pass, then the ones that did. */
export function describeCommandTests(report: CommandTestReport): string {
  const c = report.counts;
  if (report.startProblem) return `The bot didn't start in the test, so no command could be tried:\n${report.startProblem}`;
  if (!report.results.length) return "No commands to test (none were found in the code).";
  const head = `${report.results.length} commands tried: ${c.passed} passed, ${c.failed} failed, ${c.no_answer} didn't answer${c.untestable ? `, ${c.untestable} not testable here` : ""}${c.not_run ? `, ${c.not_run} not run` : ""}.`;
  const bad = report.results.filter((r) => r.verdict !== "passed");
  const lines = bad.map((r) => `${VERDICT_MARK[r.verdict]} ${r.sent} (${r.file}:${r.line})${r.problem ? `\n    ${r.problem.split("\n").slice(-4).join("\n    ")}` : ""}`);
  const good = report.results.filter((r) => r.verdict === "passed").map((r) => `✅ ${r.sent} → ${r.replies[0]?.slice(0, 100) ?? "(did something)"}`);
  return [head, lines.join("\n"), good.join("\n")].filter(Boolean).join("\n\n");
}
