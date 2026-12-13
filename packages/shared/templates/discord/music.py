"""Music: plays KojyAI's radio in a voice channel; people pick the songs.

Slash commands: /join, /leave, /play, /np, /queue, /skip
Songs come from Jamendo's free library: add JAMENDO_CLIENT_ID in Secrets.
Voice needs FFmpeg on the machine (KojyAI has it) and discord.py[voice].
"""
import asyncio
import json
import os
import shutil
import urllib.error
import urllib.request

#COMMON#

intents = discord.Intents.default()
intents.voice_states = True
RADIO = os.environ.get("KOJY_RADIO_URL", "")      # set by KojyAI for every bot
TOKEN = os.environ.get("KOJY_RADIO_TOKEN", "")


def radio_call(path, body=None):
    if not RADIO:
        return False, {"error": "The radio only works when the bot runs on KojyAI."}
    req = urllib.request.Request(RADIO + path, method="POST" if body is not None else "GET")
    if body is not None:
        req.data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
        req.add_header("Authorization", "Bearer " + TOKEN)
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            return True, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return False, json.loads(e.read() or b"{}")
        except ValueError:
            return False, {"error": f"The radio answered HTTP {e.code}."}
    except Exception as e:
        return False, {"error": f"The radio couldn't be reached ({e})."}


def song(t):
    return f"**{t['title']}** — {t['artist']}" if t else "nothing"


class MusicBot(commands.Bot):
    async def setup_hook(self) -> None:
        self.tree.on_error = tell_error
        await sync_commands(self)


bot = MusicBot(command_prefix=commands.when_mentioned, intents=intents)


@bot.tree.command(description="Join your voice channel and play the radio")
@app_commands.guild_only()
async def join(interaction: discord.Interaction) -> None:
    voice = getattr(interaction.user, "voice", None)
    channel = getattr(voice, "channel", None)
    if not isinstance(channel, (discord.VoiceChannel, discord.StageChannel)):
        await interaction.response.send_message("Join a voice channel first.", ephemeral=True)
        return
    if not RADIO or shutil.which("ffmpeg") is None:
        await interaction.response.send_message("Music needs the bot to run on KojyAI (radio and FFmpeg).", ephemeral=True)
        return
    await interaction.response.defer(thinking=True)   # connecting can take a few seconds
    client = interaction.guild.voice_client
    if client is None:
        client = await channel.connect(self_deaf=True)
    elif client.channel != channel:
        await client.move_to(channel)
    if not client.is_playing():
        client.play(discord.FFmpegPCMAudio(RADIO + "/stream.mp3", before_options="-reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5"))
    await interaction.followup.send(f"📻 Playing the radio in {channel.mention}. Pick songs with /play.")


@bot.tree.command(description="Leave the voice channel")
@app_commands.guild_only()
async def leave(interaction: discord.Interaction) -> None:
    client = interaction.guild.voice_client
    if client is None:
        await interaction.response.send_message("I'm not in a voice channel.", ephemeral=True)
        return
    await client.disconnect()
    await interaction.response.send_message("👋 Left the voice channel.")


@bot.tree.command(description="Add a song (title, artist or a style like 'chill lofi')")
@app_commands.guild_only()
@app_commands.checks.cooldown(1, 5)
async def play(interaction: discord.Interaction, song_or_style: str) -> None:
    await interaction.response.defer(thinking=True)   # the music library can take a moment
    ok, r = await asyncio.to_thread(radio_call, "/request", {"query": song_or_style[:100], "user": interaction.user.display_name})
    await interaction.followup.send(f"🎵 Added {song(r.get('track'))} (#{r.get('position')} in line)" if ok else r.get("error", "Couldn't add that."))


@bot.tree.command(description="What's playing")
async def np(interaction: discord.Interaction) -> None:
    ok, r = await asyncio.to_thread(radio_call, "/now")
    await interaction.response.send_message(f"🎶 Now playing: {song(r.get('playing'))}" if ok else r.get("error", "The radio isn't on."))


@bot.tree.command(description="What's next")
async def queue(interaction: discord.Interaction) -> None:
    ok, r = await asyncio.to_thread(radio_call, "/now")
    songs = [f"{i + 1}. {song(t)}" for i, t in enumerate(r.get("queue", [])[:10])] if ok else []
    await interaction.response.send_message(embed=discord.Embed(title="📻 Up next", description="\n".join(songs) or "The queue is empty — /play something!", color=0xE67E22))


@bot.tree.command(description="Skip the current song (needs Manage Channels)")
@app_commands.guild_only()
@app_commands.default_permissions(manage_channels=True)
@app_commands.checks.has_permissions(manage_channels=True)
async def skip(interaction: discord.Interaction) -> None:
    ok, r = await asyncio.to_thread(radio_call, "/skip", {})
    await interaction.response.send_message("⏭️ Skipped." if ok and r.get("skipped") else r.get("error", "Nothing to skip."))


if __name__ == "__main__":
    run(bot)
