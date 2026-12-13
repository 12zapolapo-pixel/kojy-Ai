"""Giveaway: people join with a command, a timed draw picks the winner.

Commands: !join, !entries. Owner: !giveaway <minutes> <prize>, !draw (now), !cancel
"""
import asyncio
import random
import time

from highrise import BaseBot
from highrise.models import SessionMetadata, User

#COMMON#


class GiveawayBot(BaseBot):
    owner_id = ""

    def __init__(self) -> None:
        super().__init__()
        self.timer: asyncio.Task | None = None

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        g = load("giveaway.json", None)
        if g and g.get("open"):
            # The bot restarted during a giveaway: the draw still happens on time.
            self.schedule(max(5, g["ends"] - time.time()))
        print("Giveaway bot is ready", flush=True)

    def schedule(self, seconds: float) -> None:
        if self.timer:
            self.timer.cancel()
        self.timer = asyncio.get_running_loop().create_task(self.draw_later(seconds))

    async def draw_later(self, seconds: float) -> None:
        await asyncio.sleep(seconds)
        await self.draw()

    async def draw(self) -> None:
        g = load("giveaway.json", None)
        if not g or not g.get("open"):
            return
        g["open"] = False
        save("giveaway.json", g)
        if not g["entries"]:
            await self.highrise.chat(f"🎁 Nobody joined the giveaway for {g['prize']}.")
            return
        winner_id = random.choice(sorted(g["entries"]))
        await self.highrise.chat(f"🎉 The winner of {g['prize']} is {g['entries'][winner_id]}! Congratulations!")

    async def on_chat(self, user: User, message: str) -> None:
        cmd, _, arg = message.strip().partition(" ")
        cmd = cmd.lower()
        g = load("giveaway.json", None)
        owner = user.id == self.owner_id
        if cmd == "!giveaway" and owner:
            minutes, _, prize = arg.strip().partition(" ")
            if not minutes.isdigit() or not 1 <= int(minutes) <= 1440 or not prize.strip():
                await self.highrise.send_whisper(user.id, "Use: !giveaway <minutes> <prize>")
                return
            save("giveaway.json", {"open": True, "prize": prize.strip(), "ends": time.time() + int(minutes) * 60, "entries": {}})
            self.schedule(int(minutes) * 60)
            await self.highrise.chat(f"🎁 GIVEAWAY: {prize.strip()}! Type !join in the next {minutes} min.")
        elif cmd == "!join":
            if not g or not g.get("open"):
                await self.highrise.send_whisper(user.id, "There's no giveaway right now.")
            elif user.id in g["entries"]:
                await self.highrise.send_whisper(user.id, "You're already in! 🍀")
            else:
                g["entries"][user.id] = user.username
                save("giveaway.json", g)
                await self.highrise.send_whisper(user.id, f"You're in the draw for {g['prize']}! 🍀")
        elif cmd == "!entries":
            if g and g.get("open"):
                left = max(0, int((g["ends"] - time.time()) // 60))
                await self.highrise.chat(f"🎁 {len(g['entries'])} in the draw for {g['prize']} — about {left} min left.")
            else:
                await self.highrise.chat("No giveaway is open.")
        elif cmd == "!draw" and owner:
            await self.draw()
        elif cmd == "!cancel" and owner and g and g.get("open"):
            g["open"] = False
            save("giveaway.json", g)
            if self.timer:
                self.timer.cancel()
            await self.highrise.chat("🎁 The giveaway was cancelled.")
        elif cmd == "!help":
            await self.highrise.chat("🎁 !join, !entries. Owner: !giveaway <minutes> <prize>, !draw, !cancel")
