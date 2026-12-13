"""Leveling: XP for chatting, levels with a level-up message, and a leaderboard.

Commands: !level (yours), !level @name, !leaderboard
"""
import random
import time

from highrise import BaseBot
from highrise.models import SessionMetadata, User

#COMMON#

XP_MIN, XP_MAX = 5, 15
COOLDOWN = 20          # seconds between messages that earn XP


def xp_for(level: int) -> int:
    """XP needed to go from this level to the next."""
    return 50 + level * 25


def level_of(xp: int) -> tuple[int, int, int]:
    """(level, xp into this level, xp this level needs)."""
    level = 0
    while xp >= xp_for(level):
        xp -= xp_for(level)
        level += 1
    return level, xp, xp_for(level)


class LevelBot(BaseBot):
    my_id = ""

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.my_id = session_metadata.user_id
        print("Leveling bot is ready", flush=True)

    async def on_chat(self, user: User, message: str) -> None:
        if user.id == self.my_id:
            return
        players = load("levels.json", {})
        me = players.setdefault(user.id, {"name": user.username, "xp": 0, "last": 0})
        me["name"] = user.username
        cmd, _, arg = message.strip().partition(" ")
        cmd = cmd.lower()
        if not cmd.startswith("!") and time.time() - me["last"] >= COOLDOWN:
            before = level_of(me["xp"])[0]
            me["xp"] += random.randint(XP_MIN, XP_MAX)
            me["last"] = time.time()
            after = level_of(me["xp"])[0]
            if after > before:
                await self.highrise.chat(f"🎉 {user.username} reached level {after}!")
        elif cmd == "!level":
            who = me
            if arg.strip():
                name = arg.strip().lstrip("@").lower()
                who = next((p for p in players.values() if p["name"].lower() == name), None)
            if who is None:
                await self.highrise.send_whisper(user.id, f"{arg.strip()} hasn't chatted here yet.")
            else:
                level, into, need = level_of(who["xp"])
                await self.highrise.send_whisper(user.id, f"⭐ {who['name']}: level {level} ({into}/{need} XP to the next)")
        elif cmd == "!leaderboard":
            best = sorted(players.values(), key=lambda p: p["xp"], reverse=True)[:5]
            lines = [f"{i + 1}. {p['name']} — level {level_of(p['xp'])[0]}" for i, p in enumerate(best)]
            for part in chunks("🏆 Top levels\n" + "\n".join(lines)):
                await self.highrise.chat(part)
        elif cmd == "!help":
            await self.highrise.chat("⭐ Chat to earn XP! !level, !level @name, !leaderboard")
        save("levels.json", players)
