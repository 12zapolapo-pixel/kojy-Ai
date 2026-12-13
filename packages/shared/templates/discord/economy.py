"""Economy: coins with /daily and /work, paying each other, and a leaderboard.

Slash commands: /balance, /daily, /work, /pay, /leaderboard, /addcoins (admin)
"""
import random
import time

#COMMON#

intents = discord.Intents.default()
DAILY, DAY = 250, 24 * 3600
WORK_MIN, WORK_MAX, WORK_COOLDOWN = 20, 80, 3600
JOBS = ["walked dogs", "fixed a bug", "delivered pizza", "streamed for an hour", "baked cookies"]


class EconomyBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)


bot = EconomyBot(command_prefix=commands.when_mentioned, intents=intents)


def wallet(wallets: dict, guild_id: int, member: discord.abc.User) -> dict:
    w = wallets.setdefault(f"{guild_id}:{member.id}", {"name": member.display_name, "coins": 0, "daily": 0, "work": 0})
    w["name"] = member.display_name
    return w


@bot.tree.command(description="Your coins (or someone else's)")
@app_commands.guild_only()
async def balance(interaction: discord.Interaction, member: discord.Member | None = None) -> None:
    who = member or interaction.user
    w = wallet(load("wallets.json", {}), interaction.guild_id, who)
    await interaction.response.send_message(f"💰 {who.display_name} has {w['coins']} coins.", ephemeral=True)


@bot.tree.command(description="Claim your daily coins")
@app_commands.guild_only()
async def daily(interaction: discord.Interaction) -> None:
    wallets = load("wallets.json", {})
    w = wallet(wallets, interaction.guild_id, interaction.user)
    wait = DAY - (time.time() - w["daily"])
    if wait > 0:
        await interaction.response.send_message(f"Come back in {int(wait // 3600)}h {int(wait % 3600 // 60)}m.", ephemeral=True)
        return
    w["coins"] += DAILY
    w["daily"] = time.time()
    save("wallets.json", wallets)
    await interaction.response.send_message(f"🎁 +{DAILY} coins! You have {w['coins']}.")


@bot.tree.command(description="Work for some coins (once an hour)")
@app_commands.guild_only()
async def work(interaction: discord.Interaction) -> None:
    wallets = load("wallets.json", {})
    w = wallet(wallets, interaction.guild_id, interaction.user)
    wait = WORK_COOLDOWN - (time.time() - w["work"])
    if wait > 0:
        await interaction.response.send_message(f"You're tired — rest {int(wait // 60) + 1} more minutes.", ephemeral=True)
        return
    pay = random.randint(WORK_MIN, WORK_MAX)
    w["coins"] += pay
    w["work"] = time.time()
    save("wallets.json", wallets)
    await interaction.response.send_message(f"💼 You {random.choice(JOBS)} and earned {pay} coins.")


@bot.tree.command(description="Give some of your coins to someone")
@app_commands.guild_only()
async def pay(interaction: discord.Interaction, member: discord.Member, amount: app_commands.Range[int, 1, 1_000_000]) -> None:
    if member.bot or member.id == interaction.user.id:
        await interaction.response.send_message("Pick someone else (not a bot).", ephemeral=True)
        return
    wallets = load("wallets.json", {})
    me = wallet(wallets, interaction.guild_id, interaction.user)
    if amount > me["coins"]:
        await interaction.response.send_message(f"You only have {me['coins']} coins.", ephemeral=True)
        return
    me["coins"] -= amount
    wallet(wallets, interaction.guild_id, member)["coins"] += amount
    save("wallets.json", wallets)
    await interaction.response.send_message(f"💸 {interaction.user.display_name} paid {member.display_name} {amount} coins.", allowed_mentions=discord.AllowedMentions.none())


@bot.tree.command(description="The richest members")
@app_commands.guild_only()
async def leaderboard(interaction: discord.Interaction) -> None:
    prefix = f"{interaction.guild_id}:"
    best = sorted((w for k, w in load("wallets.json", {}).items() if k.startswith(prefix)), key=lambda w: w["coins"], reverse=True)[:10]
    lines = [f"**{i + 1}.** {w['name']} — {w['coins']}" for i, w in enumerate(best)] or ["Nobody has coins yet — try /daily"]
    await interaction.response.send_message(embed=discord.Embed(title="🏆 Richest members", description="\n".join(lines), color=0xF1C40F))


@bot.tree.command(description="Give or take coins (admins)")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def addcoins(interaction: discord.Interaction, member: discord.Member, amount: int) -> None:
    wallets = load("wallets.json", {})
    w = wallet(wallets, interaction.guild_id, member)
    w["coins"] = max(0, w["coins"] + amount)
    save("wallets.json", wallets)
    await interaction.response.send_message(f"{member.display_name} now has {w['coins']} coins.", ephemeral=True)


if __name__ == "__main__":
    run(bot)
