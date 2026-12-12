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
