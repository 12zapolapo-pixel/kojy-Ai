/**
 * What a good bot of each kind gets right (steps 20 and 24): used by the
 * second AI's review, and handed to Kojy with the notes. Short on purpose:
 * each line is a real mistake Kojy's bots have made.
 * OWNERSHIP: apps/runner/src/agent
 */
import type { BotReport } from "@kojyai/shared/projects";

const COMMON = [
  "A function, class or setting used in one file exists in the file it's imported from, with that name.",
  "Every command in the help text exists, and every command exists in the help text.",
  "Nothing is half-built: a table that is written but never read, a setting that is never used, a TODO left in a command.",
  "Saved data survives a restart (a file or database, not only a variable), and two people at once can't corrupt it.",
  "No slow call (requests, time.sleep, a big file) blocks the bot inside a command: use aiohttp / asyncio.sleep / a thread.",
  "Secrets come from the environment (os.environ / os.getenv), never written in the code.",
];

export const CHECKLISTS: Record<BotReport["platform"], string[]> = {
  discord: [
    "The bot's intents match what the code reads (message_content for prefix commands, members for member events).",
    "Moderator commands check the user's permissions (has_permissions / default_permissions), not only that the command was used.",
    "Buttons and menus have their own custom_id; ones that must work after a restart are persistent views added in setup_hook.",
    "Errors are shown to the user privately (ephemeral=True), and an interaction is answered within 3 seconds (defer for slow work).",
    "Slash commands are synced once (setup_hook or an owner command), not on every message or on_ready loop.",
    ...COMMON,
  ],
  highrise: [
    "Whispers (on_whisper) are handled as well as room chat (on_chat) where the owner would expect it.",
    "Long messages are split (Highrise cuts chat at about 255 characters).",
    "Commands that give something away have a cooldown, and a tip is checked for its real amount and currency.",
    "Moderator actions (kick, mute, move) handle the bot not being a moderator, with a clear message.",
    "Emote ids are real Highrise emote ids, and on_user_join/leave work for people already in the room at start.",
    ...COMMON,
  ],
  telegram: [
    "Commands are registered with the handler and listed with set_my_commands.",
    "Long messages are split (Telegram stops at 4096 characters), and Markdown in user text is escaped.",
    ...COMMON,
  ],
  other: COMMON,
};

export function checklistText(platform: BotReport["platform"]): string {
  return CHECKLISTS[platform].map((l) => `- ${l}`).join("\n");
}
