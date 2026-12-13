"""Quests: three daily tasks with point rewards.

Commands: !quests (today's tasks and progress), !claim, !qpoints, !qtop
Tasks count chat messages, emotes, and people welcomed with !hi @name.
"""
import random
import time

from highrise import BaseBot
from highrise.models import SessionMetadata, User

#COMMON#

# kind → (task text, how many, reward points)
QUESTS = {
    "chat": ("Send {n} messages", 10, 30),
    "emote": ("Do {n} emotes", 3, 20),
    "welcome": ("Welcome {n} people with !hi @name", 2, 40),
    "visit": ("Be here when the bot announces a quest", 1, 10),
}


def today() -> str:
    return time.strftime("%Y-%m-%d", time.gmtime())


class QuestBot(BaseBot):
    async def on_start(self, session_metadata: SessionMetadata) -> None:
        print("Quest bot is ready", flush=True)

    def player(self, players: dict, user: User) -> dict:
        p = players.setdefault(user.id, {"name": user.username, "points": 0})
        p["name"] = user.username
        if p.get("day") != today():
            # Three tasks for today, the same mix for everyone on the same day.
            kinds = random.Random(today()).sample(sorted(QUESTS), 3)
            p.update({"day": today(), "tasks": {k: 0 for k in kinds}, "claimed": False})
        return p

    async def progress(self, user: User, kind: str) -> None:
        players = load("quests.json", {})
        p = self.player(players, user)
        if kind in p["tasks"]:
            p["tasks"][kind] += 1
            if p["tasks"][kind] == QUESTS[kind][1]:
                await self.highrise.send_whisper(user.id, f"✅ Quest done: {QUESTS[kind][0].format(n=QUESTS[kind][1])}")
        save("quests.json", players)

    async def on_emote(self, user: User, emote_id: str, receiver: User | None) -> None:
        await self.progress(user, "emote")

    async def on_chat(self, user: User, message: str) -> None:
        cmd, _, arg = message.strip().partition(" ")
        cmd = cmd.lower()
        if not cmd.startswith("!"):
            await self.progress(user, "chat")
            return
        players = load("quests.json", {})
        p = self.player(players, user)
        if cmd == "!quests":
            lines = [f"{'✅' if p['tasks'][k] >= QUESTS[k][1] else '⬜'} {QUESTS[k][0].format(n=QUESTS[k][1])} ({min(p['tasks'][k], QUESTS[k][1])}/{QUESTS[k][1]}) +{QUESTS[k][2]}"
                     for k in p["tasks"]]
            for part in chunks("📜 Today's quests\n" + "\n".join(lines) + ("\nAll done? !claim" if not p["claimed"] else "\nClaimed today ✔")):
                await self.highrise.send_whisper(user.id, part)
        elif cmd == "!claim":
            done = [k for k in p["tasks"] if p["tasks"][k] >= QUESTS[k][1]]
            if p["claimed"] or not done:
                await self.highrise.send_whisper(user.id, "Nothing to claim yet — see !quests" if not p["claimed"] else "Already claimed today.")
            else:
                reward = sum(QUESTS[k][2] for k in done) + (50 if len(done) == len(p["tasks"]) else 0)
                p["points"] += reward
                p["claimed"] = True
                await self.highrise.chat(f"🏅 {user.username} claimed {reward} quest points!")
        elif cmd == "!hi" and arg.strip().startswith("@"):
            await self.highrise.chat(f"👋 Welcome {arg.strip()}, from {user.username}!")
            save("quests.json", players)
            await self.progress(user, "welcome")
            return
        elif cmd == "!qpoints":
            await self.highrise.send_whisper(user.id, f"You have {p['points']} quest points.")
        elif cmd == "!qtop":
            best = sorted(players.values(), key=lambda x: x["points"], reverse=True)[:5]
            for part in chunks("🏆 Quest leaders\n" + "\n".join(f"{i + 1}. {x['name']} — {x['points']}" for i, x in enumerate(best))):
                await self.highrise.chat(part)
        elif cmd == "!help":
            await self.highrise.chat("📜 !quests, !claim, !qpoints, !qtop, !hi @name")
        save("quests.json", players)
