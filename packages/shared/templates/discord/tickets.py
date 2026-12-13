"""Tickets: a button opens a private channel between the member and the staff.

Slash commands: /ticketsetup (staff role and category), /ticketpanel (post the button)
Buttons keep working after a restart (persistent views, added in setup_hook).
"""
#COMMON#

intents = discord.Intents.default()


class OpenTicket(discord.ui.View):
    def __init__(self) -> None:
        super().__init__(timeout=None)

    @discord.ui.button(label="Open a ticket", emoji="🎫", style=discord.ButtonStyle.primary, custom_id="tickets:open")
    async def open_ticket(self, interaction: discord.Interaction, button: discord.ui.Button) -> None:
        guild = interaction.guild
        settings = load("tickets.json", {}).get(str(guild.id), {})
        staff = guild.get_role(int(settings["staff"])) if settings.get("staff") else None
        if staff is None:
            await interaction.response.send_message("Tickets aren't set up yet — an admin needs to run /ticketsetup.", ephemeral=True)
            return
        open_ = load("open_tickets.json", {})
        if str(interaction.user.id) in open_.get(str(guild.id), {}):
            await interaction.response.send_message("You already have an open ticket.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True, thinking=True)  # making a channel can take a moment
        overwrites = {
            guild.default_role: discord.PermissionOverwrite(view_channel=False),
            interaction.user: discord.PermissionOverwrite(view_channel=True, send_messages=True, attach_files=True),
            staff: discord.PermissionOverwrite(view_channel=True, send_messages=True),
            guild.me: discord.PermissionOverwrite(view_channel=True, send_messages=True, manage_channels=True),
        }
        category = guild.get_channel(int(settings["category"])) if settings.get("category") else None
        channel = await guild.create_text_channel(f"ticket-{interaction.user.name}"[:90], overwrites=overwrites,
                                                  category=category if isinstance(category, discord.CategoryChannel) else None)
        open_.setdefault(str(guild.id), {})[str(interaction.user.id)] = channel.id
        save("open_tickets.json", open_)
        await channel.send(f"{interaction.user.mention} {staff.mention} — tell us what you need. Staff will be with you soon.", view=CloseTicket())
        await interaction.followup.send(f"Your ticket: {channel.mention}", ephemeral=True)


class CloseTicket(discord.ui.View):
    def __init__(self) -> None:
        super().__init__(timeout=None)

    @discord.ui.button(label="Close Ticket", emoji="🔒", style=discord.ButtonStyle.danger, custom_id="tickets:close")
    async def close(self, interaction: discord.Interaction, button: discord.ui.Button) -> None:
        open_ = load("open_tickets.json", {})
        mine = open_.get(str(interaction.guild_id), {})
        owner = next((uid for uid, cid in mine.items() if cid == interaction.channel_id), None)
        staff_id = load("tickets.json", {}).get(str(interaction.guild_id), {}).get("staff")
        is_staff = any(str(r.id) == str(staff_id) for r in getattr(interaction.user, "roles", []))
        if str(interaction.user.id) != owner and not is_staff and not interaction.user.guild_permissions.manage_channels:
            await interaction.response.send_message("Only the person who opened it or staff can close it.", ephemeral=True)
            return
        if owner:
            mine.pop(owner, None)
            save("open_tickets.json", open_)
        await interaction.response.send_message("🔒 Closing this ticket…")
        await interaction.channel.delete(reason=f"Ticket closed by {interaction.user}")


class TicketBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.add_view(OpenTicket())   # buttons on old messages keep working after a restart
        self.add_view(CloseTicket())
        self.tree.on_error = tell_error
        await sync_commands(self)


bot = TicketBot(command_prefix=commands.when_mentioned, intents=intents)


@bot.tree.command(description="Set the staff role (and the category tickets go in)")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def ticketsetup(interaction: discord.Interaction, staff_role: discord.Role, category: discord.CategoryChannel | None = None) -> None:
    settings = load("tickets.json", {})
    settings[str(interaction.guild_id)] = {"staff": staff_role.id, "category": category.id if category else None}
    save("tickets.json", settings)
    await interaction.response.send_message(f"Tickets go to {staff_role.mention}{' in ' + category.name if category else ''}. Now post the button with /ticketpanel.", ephemeral=True)


@bot.tree.command(description="Post the Open a ticket button in this channel")
@app_commands.guild_only()
@app_commands.default_permissions(manage_guild=True)
@app_commands.checks.has_permissions(manage_guild=True)
async def ticketpanel(interaction: discord.Interaction) -> None:
    embed = discord.Embed(title="Need help?", description="Press the button to open a private ticket with the staff.", color=0x5865F2)
    await interaction.response.send_message(embed=embed, view=OpenTicket())


if __name__ == "__main__":
    run(bot)
