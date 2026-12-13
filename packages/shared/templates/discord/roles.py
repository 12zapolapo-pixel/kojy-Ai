"""Role buttons (reaction roles): members pick roles by pressing buttons.

Slash commands: /roleadd (a role and its emoji), /roleremove, /rolepanel (post the buttons)
Buttons keep working after a restart (handled by their custom_id).
"""
#COMMON#

intents = discord.Intents.default()


class RoleBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)

    async def on_interaction(self, interaction: discord.Interaction) -> None:
        custom_id = (interaction.data or {}).get("custom_id", "")
        if interaction.type != discord.InteractionType.component or not custom_id.startswith("role:"):
            return
        role = interaction.guild.get_role(int(custom_id.split(":")[1])) if interaction.guild else None
        if role is None or str(role.id) not in load("role_panel.json", {}).get(str(interaction.guild_id), {}):
            await interaction.response.send_message("That role isn't offered any more.", ephemeral=True)
            return
        try:
            if role in interaction.user.roles:
                await interaction.user.remove_roles(role, reason="Role buttons")
                text = f"Removed {role.mention}."
            else:
                await interaction.user.add_roles(role, reason="Role buttons")
                text = f"You now have {role.mention}."
        except discord.Forbidden:
            text = "I can't give that role: the bot's role must be above it, with Manage Roles."
        await interaction.response.send_message(text, ephemeral=True)


bot = RoleBot(command_prefix=commands.when_mentioned, intents=intents)


@bot.tree.command(description="Offer a role on the role panel")
@app_commands.guild_only()
@app_commands.default_permissions(manage_roles=True)
@app_commands.checks.has_permissions(manage_roles=True)
async def roleadd(interaction: discord.Interaction, role: discord.Role, emoji: str = "") -> None:
    if role.managed or role.is_default():
        await interaction.response.send_message("That role can't be handed out.", ephemeral=True)
        return
    panel = load("role_panel.json", {})
    roles = panel.setdefault(str(interaction.guild_id), {})
    if len(roles) >= 20 and str(role.id) not in roles:
        await interaction.response.send_message("A panel holds up to 20 roles.", ephemeral=True)
        return
    roles[str(role.id)] = {"name": role.name, "emoji": emoji[:40]}
    save("role_panel.json", panel)
    await interaction.response.send_message(f"Added {role.mention}. Post (or re-post) the panel with /rolepanel.", ephemeral=True)


@bot.tree.command(description="Stop offering a role")
@app_commands.guild_only()
@app_commands.default_permissions(manage_roles=True)
@app_commands.checks.has_permissions(manage_roles=True)
async def roleremove(interaction: discord.Interaction, role: discord.Role) -> None:
    panel = load("role_panel.json", {})
    panel.get(str(interaction.guild_id), {}).pop(str(role.id), None)
    save("role_panel.json", panel)
    await interaction.response.send_message(f"Removed {role.name} from the panel. Re-post it with /rolepanel.", ephemeral=True)


@bot.tree.command(description="Post the role buttons in this channel")
@app_commands.guild_only()
@app_commands.default_permissions(manage_roles=True)
@app_commands.checks.has_permissions(manage_roles=True)
async def rolepanel(interaction: discord.Interaction, title: str = "Pick your roles") -> None:
    roles = load("role_panel.json", {}).get(str(interaction.guild_id), {})
    if not roles:
        await interaction.response.send_message("Add roles first with /roleadd.", ephemeral=True)
        return
    view = discord.ui.View(timeout=None)
    for role_id, r in roles.items():
        view.add_item(discord.ui.Button(label=r["name"][:80], emoji=r["emoji"] or None, custom_id=f"role:{role_id}"))
    embed = discord.Embed(title=title[:200], description="Press a button to get a role; press it again to remove it.", color=0x2ECC71)
    await interaction.response.send_message(embed=embed, view=view)


if __name__ == "__main__":
    run(bot)
