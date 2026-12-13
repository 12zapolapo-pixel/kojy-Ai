// Builds packages/shared/src/projects/templates.ts from packages/shared/templates/*/bot.py
// (the starter bots in Bot Studio). Run after editing a template:
//   node scripts/gen-templates.mjs
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../packages/shared/templates/", import.meta.url);
const common = readFileSync(new URL("_common.py", dir), "utf8").trim();

// id → what the Studio shows and how Kojy tests it.
const META = {
  starter:    { name: "Starter",         emoji: "✨", cls: "StarterBot",    desc: "The smallest working bot — tell Kojy what to add.", tryChat: ["!ping"] },
  greeter:    { name: "Greeter",         emoji: "👋", cls: "GreeterBot",    desc: "Welcomes everyone who joins, waves, says goodbye.", tryChat: ["!hello"], join: true },
  moderation: { name: "Moderation",      emoji: "🛡️", cls: "ModerationBot", desc: "Mutes banned words, kicks after 3 warnings. Needs moderator rights.", tryChat: ["!help"] },
  tips:       { name: "Tip Rewards",     emoji: "💛", cls: "TipBot",        desc: "Thanks tippers and keeps a leaderboard (!top).", tryChat: ["!top"] },
  emotes:     { name: "Emote Commands",  emoji: "💃", cls: "EmoteBot",      desc: "!e <number> makes your avatar emote; !dance for a random dance.", tryChat: ["!e 1", "!dance"] },
  host:       { name: "Room Host",       emoji: "🎤", cls: "HostBot",       desc: "Welcomes people, timed announcements, !rules.", tryChat: ["!rules"], join: true },
  economy:    { name: "Economy",         emoji: "💰", cls: "EconomyBot",    desc: "Coins for chatting, !daily bonus, !give, !top.", tryChat: ["hi", "!daily", "!balance"] },
  trivia:     { name: "Trivia",          emoji: "❓", cls: "TriviaBot",     desc: "!trivia questions, points and a leaderboard.", tryChat: ["!trivia", "!leaderboard"] },
  voice:      { name: "Voice Manager",   emoji: "🎙️", cls: "VoiceBot",      desc: "Owner can check voice chat and invite or remove speakers.", tryChat: ["!help"] },
  radio:      { name: "DJ / Radio",      emoji: "📻", cls: "RadioBot",      desc: "People pick the music on KojyAI's radio: !play, !np, !queue, !skip.", tryChat: ["!help", "!np"] },
  teleport:   { name: "Teleport",        emoji: "📍", cls: "TeleportBot",   desc: "Named spots, !tp <spot>, owner-only areas. Needs moderator rights.", tryChat: ["!spots", "!help"] },
  casino:     { name: "Casino Games",    emoji: "🎰", cls: "CasinoBot",     desc: "Slots, blackjack and coin flip for points (never real gold).", tryChat: ["!points", "!slots 10", "!flip heads 5"] },
  vip:        { name: "VIP Gate",        emoji: "⭐", cls: "VipBot",        desc: "A VIP list and a VIP-only area. Needs moderator rights.", tryChat: ["!vip", "!viplist"], join: true },
  follow:     { name: "Follow Me",       emoji: "👣", cls: "FollowBot",     desc: "The bot follows someone around the room: !follow, !stop, !come.", tryChat: ["!follow", "!stop"] },
  tipgoal:    { name: "Tip Goals",       emoji: "🎯", cls: "TipGoalBot",    desc: "A goal bar in chat, top tippers and thank-you emotes.", tryChat: ["!goal", "!toptips"] },
  quests:     { name: "Quests",          emoji: "📜", cls: "QuestBot",      desc: "Three daily tasks with rewards: !quests, !claim.", tryChat: ["hello", "!quests", "!qpoints"] },
  leveling:   { name: "Leveling",        emoji: "🆙", cls: "LevelBot",      desc: "XP for chatting, level-ups and a leaderboard.", tryChat: ["hello", "!level", "!leaderboard"] },
  giveaway:   { name: "Giveaway",        emoji: "🎁", cls: "GiveawayBot",   desc: "Join with !join, a timed draw, the winner announced.", tryChat: ["!join", "!entries"] },
};

const highrise = Object.entries(META).map(([id, m]) => {
  const code = readFileSync(new URL(`${id}/bot.py`, dir), "utf8").replace("#COMMON#", common);
  if (!code.includes(`class ${m.cls}(BaseBot)`)) throw new Error(`${id}: class ${m.cls} not found`);
  return { id, platform: "highrise", name: m.name, emoji: m.emoji, description: m.desc, entrypoint: `bot:${m.cls}`, tryChat: m.tryChat, join: !!m.join, files: { "bot.py": code } };
});

// Step 31: Discord starters (packages/shared/templates/discord/<id>.py → main.py). tryChat are test_discord steps' commands.
const discordCommon = readFileSync(new URL("discord/_common.py", dir), "utf8").trim();
const DISCORD = {
  moderation: { name: "Moderation",        emoji: "🛡️", desc: "Warn, kick, ban and timeout, with permission checks and a log channel.", tryChat: ["/warn", "/warnings", "/modlog"] },
  economy:    { name: "Economy",           emoji: "💰", desc: "Coins with /daily and /work, /pay and a leaderboard.", tryChat: ["/daily", "/balance", "/leaderboard"] },
  tickets:    { name: "Tickets",           emoji: "🎫", desc: "A button opens a private channel with the staff role; Close Ticket ends it.", tryChat: ["/ticketsetup", "/ticketpanel"] },
  leveling:   { name: "Leveling",          emoji: "🆙", desc: "XP for chatting, level-ups, level roles and a leaderboard.", tryChat: ["/rank", "/leaderboard"] },
  welcome:    { name: "Welcome & Auto-role", emoji: "👋", desc: "Greets new members in a channel and gives them a role.", tryChat: ["/welcomesetup", "/welcometest"] },
  polls:      { name: "Polls & Suggestions", emoji: "📊", desc: "Button polls with live counts, and a suggestions channel.", tryChat: ["/poll", "/suggestsetup"] },
  roles:      { name: "Role Buttons",      emoji: "🎭", desc: "Members pick roles by pressing buttons (reaction roles).", tryChat: ["/roleadd", "/rolepanel"] },
  music:      { name: "Music",             emoji: "🎵", desc: "Plays KojyAI's radio in voice; people pick songs with /play.", tryChat: ["/np", "/queue"] },
};
const discord = Object.entries(DISCORD).map(([id, m]) => {
  const code = readFileSync(new URL(`discord/${id}.py`, dir), "utf8").replace("#COMMON#", discordCommon);
  if (!/^bot = \w+\(/m.test(code) || !code.includes("run(bot)")) throw new Error(`discord/${id}: no bot = …( / run(bot)`);
  const requirements = id === "music" ? "discord.py[voice]>=2.3\n" : "discord.py>=2.3\n";
  return { id: `discord-${id}`, platform: "discord", name: m.name, emoji: m.emoji, description: m.desc, entrypoint: "run: python main.py", tryChat: m.tryChat, join: false, files: { "main.py": code, "requirements.txt": requirements } };
});

// Step 33: Telegram starters (packages/shared/templates/telegram/<id>.py → main.py), python-telegram-bot.
const TELEGRAM = {
  group: { name: "Group Helper", emoji: "✈️", desc: "Telegram: rules, a button menu, welcomes, warnings and bans for admins, no links from strangers.", tryChat: ["/start", "/menu", "/rules"] },
};
const telegram = Object.entries(TELEGRAM).map(([id, m]) => {
  const code = readFileSync(new URL(`telegram/${id}.py`, dir), "utf8");
  if (!code.includes("run_polling(")) throw new Error(`telegram/${id}: no run_polling(`);
  return { id: `telegram-${id}`, platform: "telegram", name: m.name, emoji: m.emoji, description: m.desc, entrypoint: "run: python main.py", tryChat: m.tryChat, join: false, files: { "main.py": code, "requirements.txt": "python-telegram-bot>=21,<23\n" } };
});
// Step 34: Node.js starters (packages/shared/templates/node/<id>.js → index.js, with a package.json).
const NODE = {
  discordjs: { platform: "discord", name: "Discord (Node.js)", emoji: "🟩", desc: "A discord.js bot in JavaScript: /ping, /roll, /serverinfo and /help, ready to grow.", tryChat: ["/ping", "/roll"], deps: { "discord.js": "^14.16.0" } },
};
const node = Object.entries(NODE).map(([id, m]) => {
  const code = readFileSync(new URL(`node/${id}.js`, dir), "utf8");
  const pkg = { name: `kojy-${id}`, version: "1.0.0", private: true, main: "index.js", scripts: { start: "node index.js" }, engines: { node: ">=20" }, dependencies: m.deps };
  return { id: `node-${id}`, platform: m.platform, name: m.name, emoji: m.emoji, description: m.desc, entrypoint: "run: node index.js", tryChat: m.tryChat, join: false, files: { "index.js": code, "package.json": JSON.stringify(pkg, null, 2) + "\n" } };
});
const templates = [...highrise, ...discord, ...telegram, ...node];

writeFileSync(new URL("../packages/shared/src/projects/templates.ts", import.meta.url), `// GENERATED by scripts/gen-templates.mjs from packages/shared/templates — edit those, then re-run.
/* eslint-disable */

export interface BotTemplate {
  id: string; platform: "highrise" | "discord" | "telegram"; name: string; emoji: string; description: string; entrypoint: string;
  /** Chat lines Kojy uses to test it in the fake room. */
  tryChat: string[]; join: boolean;
  files: Record<string, string>;
}

export const BOT_TEMPLATES: BotTemplate[] = ${JSON.stringify(templates, null, 2)};
`);
console.log(`wrote ${templates.length} templates`);
