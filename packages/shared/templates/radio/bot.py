"""DJ / Radio: people pick the music on KojyAI's radio for this room.

Commands: !play <song or style>, !np (now playing), !queue, !skip (owner), !radio
Set up: the room's radio URL is in KojyAI (Room tab → Radio). Songs come from
Jamendo: add JAMENDO_CLIENT_ID in Secrets.
"""
import asyncio
import json
import os
import urllib.error
import urllib.request

from highrise import BaseBot
from highrise.models import SessionMetadata, User

#COMMON#

RADIO = os.environ.get("KOJY_RADIO_URL", "")      # set by KojyAI for every bot
TOKEN = os.environ.get("KOJY_RADIO_TOKEN", "")


def radio_call(path, body=None):
    """GET (or POST with a body) to the radio; returns (ok, json)."""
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
            return False, {"error": f"HTTP {e.code}"}
    except Exception as e:  # network down, radio not set up…
        return False, {"error": str(e)}


def song(t):
    return f"{t['title']} — {t['artist']}" if t else "nothing"


class RadioBot(BaseBot):
    owner_id = ""

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        print("Radio bot is ready", flush=True)

    async def on_chat(self, user: User, message: str) -> None:
        cmd, _, arg = message.strip().partition(" ")
        cmd = cmd.lower()
        if cmd not in ("!play", "!np", "!queue", "!skip", "!radio", "!help"):
            return
        if not RADIO:
            await self.highrise.send_whisper(user.id, "The radio only works when the bot runs on KojyAI.")
            return
        if cmd == "!play":
            if not arg.strip():
                await self.highrise.send_whisper(user.id, "Use: !play <song, artist or style>, e.g. !play chill lofi")
                return
            ok, r = await asyncio.to_thread(radio_call, "/request", {"query": arg.strip()[:100], "user": user.username})
            if ok:
                await self.highrise.chat(f"🎵 {user.username} added {song(r.get('track'))} (#{r.get('position')} in line)")
            else:
                await self.highrise.send_whisper(user.id, r.get("error", "Couldn't add that.")[:240])
        elif cmd == "!np":
            ok, r = await asyncio.to_thread(radio_call, "/now")
            await self.highrise.chat(f"🎶 Now playing: {song(r.get('playing'))}" if ok else "The radio isn't on yet.")
        elif cmd == "!queue":
            ok, r = await asyncio.to_thread(radio_call, "/now")
            queue = r.get("queue", []) if ok else []
            lines = [f"{i + 1}. {song(t)}" for i, t in enumerate(queue[:8])] or ["The queue is empty — !play something!"]
            for part in chunks("📻 Up next\n" + "\n".join(lines)):
                await self.highrise.chat(part)
        elif cmd == "!skip":
            if user.id != self.owner_id:
                await self.highrise.send_whisper(user.id, "Only the room owner can skip.")
                return
            ok, r = await asyncio.to_thread(radio_call, "/skip", {})
            await self.highrise.chat("⏭️ Skipped." if ok and r.get("skipped") else "Nothing to skip.")
        elif cmd == "!radio":
            await self.highrise.chat("📻 This room's radio is run by KojyAI. Pick songs with !play <song or style>.")
        elif cmd == "!help":
            await self.highrise.chat("📻 Commands: !play <song or style>, !np, !queue, !skip (owner), !radio")
