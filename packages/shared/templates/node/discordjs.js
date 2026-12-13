// A Discord bot in Node.js (discord.js v14).
//   /ping        is the bot alive, and how fast
//   /roll [max]  a random number
//   /serverinfo  members, channels, when the server was made
//   /help        this list
// Needs DISCORD_TOKEN (Developer Portal → your app → Bot → Reset Token).
// DISCORD_GUILD_ID (your test server) makes new commands show up at once.
const { Client, Events, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Is the bot alive, and how fast?"),
  new SlashCommandBuilder().setName("roll").setDescription("Roll a random number")
    .addIntegerOption((o) => o.setName("max").setDescription("Highest number (default 100)").setMinValue(2).setMaxValue(1_000_000)),
  new SlashCommandBuilder().setName("serverinfo").setDescription("About this server"),
  new SlashCommandBuilder().setName("help").setDescription("What this bot can do"),
];

const handlers = {
  async ping(interaction) {
    await interaction.reply(`🏓 Pong! ${Math.round(interaction.client.ws.ping)} ms`);
  },
  async roll(interaction) {
    const max = interaction.options.getInteger("max") ?? 100;
    await interaction.reply(`🎲 ${1 + Math.floor(Math.random() * max)} (1–${max})`);
  },
  async serverinfo(interaction) {
    const guild = interaction.guild;
    if (!guild) return interaction.reply({ content: "Use this in a server.", flags: MessageFlags.Ephemeral });
    const embed = new EmbedBuilder()
      .setTitle(guild.name)
      .addFields(
        { name: "Members", value: String(guild.memberCount), inline: true },
        { name: "Channels", value: String(guild.channels.cache.size), inline: true },
        { name: "Created", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true },
      );
    await interaction.reply({ embeds: [embed] });
  },
  async help(interaction) {
    await interaction.reply({ content: commands.map((c) => `/${c.name} — ${c.description}`).join("\n"), flags: MessageFlags.Ephemeral });
  },
};

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Set DISCORD_TOKEN in Secrets (Discord Developer Portal → your app → Bot → Reset Token).");
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (ready) => {
  console.log(`Logged in as ${ready.user.tag}`);
  const rest = new REST().setToken(token);
  const body = commands.map((c) => c.toJSON());
  const guildId = process.env.DISCORD_GUILD_ID;
  // Synced once at start: on the test server at once, or everywhere (can take up to an hour).
  if (guildId) await rest.put(Routes.applicationGuildCommands(ready.user.id, guildId), { body });
  else await rest.put(Routes.applicationCommands(ready.user.id), { body });
  console.log(`${body.length} commands synced ${guildId ? "to the test server" : "globally"}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const handler = handlers[interaction.commandName];
  if (!handler) return;
  try {
    await handler(interaction);
  } catch (err) {
    console.error(`/${interaction.commandName} failed:`, err);
    const reply = { content: "Something went wrong with that command.", flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

client.login(token);
