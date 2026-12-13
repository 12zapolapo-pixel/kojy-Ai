"""Tip goals: a goal bar in chat, top tippers, and thank-you emotes.

Commands: !goal (the bar), !toptips. Owner: !setgoal <gold> <what it's for>, !resetgoal
"""
from highrise import BaseBot
from highrise.models import CurrencyItem, Item, SessionMetadata, User

#COMMON#

THANKS_EMOTE = "emote-bow"


def bar(have: int, goal: int, width: int = 10) -> str:
    filled = min(width, int(width * have / goal)) if goal else 0
    return "▰" * filled + "▱" * (width - filled) + f" {have}/{goal}g"


class TipGoalBot(BaseBot):
    owner_id = ""
    my_id = ""

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        self.my_id = session_metadata.user_id
        print("Tip goal bot is ready", flush=True)

    async def on_tip(self, sender: User, receiver: User, tip: CurrencyItem | Item) -> None:
        if receiver.id != self.my_id or not isinstance(tip, CurrencyItem) or tip.type != "gold":
            return
        goal = load("goal.json", {"target": 1000, "for": "the next party", "have": 0})
        goal["have"] += tip.amount
        save("goal.json", goal)
        tippers = load("tippers.json", {})
        entry = tippers.setdefault(sender.id, {"name": sender.username, "gold": 0})
        entry["name"] = sender.username
        entry["gold"] += tip.amount
        save("tippers.json", tippers)
        await self.highrise.send_emote(THANKS_EMOTE, sender.id)
        await self.highrise.chat(f"💛 Thank you {sender.username} for {tip.amount}g!\n{bar(goal['have'], goal['target'])}")
        if goal["have"] >= goal["target"] > goal["have"] - tip.amount:
            await self.highrise.chat(f"🎉 GOAL REACHED: {goal['for']}! Thank you all!")

    async def on_chat(self, user: User, message: str) -> None:
        cmd, _, arg = message.strip().partition(" ")
        cmd = cmd.lower()
        goal = load("goal.json", {"target": 1000, "for": "the next party", "have": 0})
        if cmd == "!goal":
            await self.highrise.chat(f"🎯 Goal: {goal['for']}\n{bar(goal['have'], goal['target'])}")
        elif cmd == "!toptips":
            best = sorted(load("tippers.json", {}).values(), key=lambda t: t["gold"], reverse=True)[:5]
            lines = [f"{i + 1}. {t['name']} — {t['gold']}g" for i, t in enumerate(best)] or ["No tips yet!"]
            for part in chunks("🏆 Top tippers\n" + "\n".join(lines)):
                await self.highrise.chat(part)
        elif cmd == "!setgoal" and user.id == self.owner_id:
            amount, _, what = arg.strip().partition(" ")
            if not amount.isdigit() or int(amount) <= 0:
                await self.highrise.send_whisper(user.id, "Use: !setgoal <gold> <what it's for>")
                return
            save("goal.json", {"target": int(amount), "for": what.strip() or "our goal", "have": 0})
            await self.highrise.chat(f"🎯 New goal: {what.strip() or 'our goal'} — {amount}g")
        elif cmd == "!resetgoal" and user.id == self.owner_id:
            goal["have"] = 0
            save("goal.json", goal)
            await self.highrise.chat("🎯 The goal bar starts again from 0.")
        elif cmd == "!help":
            await self.highrise.chat("💛 Tip the bot! !goal, !toptips. Owner: !setgoal <gold> <for>, !resetgoal")
