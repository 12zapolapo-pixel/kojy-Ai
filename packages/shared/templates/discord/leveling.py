"""Leveling: XP for chatting (with a cooldown), level-ups, level roles and a leaderboard.

Slash commands: /rank, /leaderboard, /levelrole (admin: a role at a level)
"""
import random
import time

#COMMON#

intents = discord.Intents.default()   # counting messages doesn't need to read them
XP_MIN, XP_MAX, COOLDOWN = 10, 20, 60


def xp_for(level: int) -> int:
    return 5 * level * level + 50 * level + 100


def level_of(xp: int) -> tuple[int, int, int]:
    level = 0
    while xp >= xp_for(level):
        xp -= xp_for(level)
        level += 1
    return level, xp, xp_for(level)


class LevelBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)

    async def on_message(self, message: discord.Message) -> None:
        if message.author.bot or message.guild is None:
            return
        players = load("levels.json", {})
        key = f"{message.guild.id}:{message.author.id}"
        p = players.setdefault(key, {"name": message.author.display_name, "xp": 0, "last": 0})
        if time.time() - p["last"] < COOLDOWN:
            return
        before = level_of(p["xp"])[0]
        p.update(name=message.author.display_name, xp=p["xp"] + random.randint(XP_MIN, XP_MAX), last=time.time())
        save("levels.json", players)
        after = level_of(p["xp"])[0]
        if after > before:
            await message.channel.send(f"🎉 {message.author.mention} reached level {after}!", allowed_mentions=discord.AllowedMentions(users=False))
            role_id = load("level_roles.json", {}).get(str(message.guild.id), {}).get(str(after))
            role = message.guild.get_role(int(role_id)) if role_id else None
            if role and isinstance(message.author, discord.Member):
                try:
                    await message.author.add_roles(role, reason=f"Reached level {after}")
                except discord.Forbidden:
                    log.warning("Can't give %s: move the bot's role above it", role.name)


bot = LevelBot(command_prefix=commands.when_mentioned, intents=intents)


@bot.tree.command(description="Your level (or someone else's)")
@app_commands.guild_only()
async def rank(interaction: discord.Interaction, member: discord.Member | None = None) -> None:
    who = member or interaction.user
    p = load("levels.json", {}).get(f"{interaction.guild_id}:{who.id}", {"xp": 0})
    level, into, need = level_of(p["xp"])
    bar = "▰" * int(10 * into / need) + "▱" * (10 - int(10 * into / need))
    await interaction.response.send_message(f"⭐ **{who.display_name}** — level {level}\n{bar} {into}/{need} XP")


@bot.tree.command(description="The top levels in this server")
@app_commands.guild_only()
async def leaderboard(interaction: discord.Interaction) -> None:
    prefix = f"{interaction.guild_id}:"
    best = sorted((p for k, p in load("levels.json", {}).items() if k.startswith(prefix)), key=lambda p: p["xp"], reverse=True)[:10]
    lines = [f"**{i + 1}.** {p['name']} — level {level_of(p['xp'])[0]}" for i, p in enumerate(best)] or ["Nobody has XP yet — start chatting!"]
    await interaction.response.send_message(embed=discord.Embed(title="🏆 Top levels", description="\n".join(lines), color=0x9B59B6))


@bot.tree.command(description="Give a role to everyone who reaches a level")
@app_commands.guild_only()
@app_commands.default_permissions(manage_roles=True)
@app_commands.checks.has_permissions(manage_roles=True)
async def levelrole(interaction: discord.Interaction, level: app_commands.Range[int, 1, 500], role: discord.Role) -> None:
    roles = load("level_roles.json", {})
    roles.setdefault(str(interaction.guild_id), {})[str(level)] = role.id
    save("level_roles.json", roles)
    await interaction.response.send_message(f"Level {level} gives {role.mention}. (The bot's role must be above it.)", ephemeral=True)


if __name__ == "__main__":
    run(bot)
