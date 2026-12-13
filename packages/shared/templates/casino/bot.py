"""Casino games for points (never real gold): slots, blackjack and coin flip.

Commands: !points, !slots <bet>, !flip <heads|tails> <bet>, !bj <bet>, !hit, !stand, !top
Everyone starts with 500 points and can claim 100 more a day with !daily.
"""
import random
import time

from highrise import BaseBot
from highrise.models import SessionMetadata, User

#COMMON#

START = 500
DAILY = 100
DAY = 24 * 3600
MAX_BET = 1000
REELS = ["🍒", "🍋", "🔔", "⭐", "💎"]
CARDS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 10, 10, 11]


def hand_value(cards):
    total = sum(cards)
    aces = cards.count(11)
    while total > 21 and aces:
        total -= 10
        aces -= 1
    return total


class CasinoBot(BaseBot):
    def __init__(self) -> None:
        super().__init__()
        self.tables = {}  # user id → {"bet", "you", "dealer"} for blackjack in progress

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        print("Casino bot is ready", flush=True)

    async def on_chat(self, user: User, message: str) -> None:
        parts = message.strip().lower().split()
        if not parts or not parts[0].startswith("!"):
            return
        cmd, args = parts[0], parts[1:]
        players = load("points.json", {})
        me = players.setdefault(user.id, {"name": user.username, "points": START, "daily": 0})
        me["name"] = user.username
        say = lambda text: self.highrise.send_whisper(user.id, text)

        def bet_from(arg):
            if not arg.isdigit() or not 1 <= int(arg) <= MAX_BET:
                return None
            return int(arg) if int(arg) <= me["points"] else None

        if cmd == "!points":
            await say(f"🎰 You have {me['points']} points.")
        elif cmd == "!daily":
            if time.time() - me["daily"] >= DAY:
                me["points"] += DAILY
                me["daily"] = time.time()
                await say(f"+{DAILY} points! You have {me['points']}.")
            else:
                await say("You already claimed today's points.")
        elif cmd == "!slots":
            bet = bet_from(args[0]) if args else None
            if bet is None:
                await say(f"Use: !slots <bet> (1–{MAX_BET}, up to your {me['points']} points)")
            else:
                spin = [random.choice(REELS) for _ in range(3)]
                win = bet * 10 if len(set(spin)) == 1 else bet * 2 if len(set(spin)) == 2 else 0
                me["points"] += win - bet
                await self.highrise.chat(f"{' '.join(spin)}  {user.username} {'wins ' + str(win) if win else 'loses ' + str(bet)}!")
        elif cmd == "!flip":
            bet = bet_from(args[1]) if len(args) == 2 and args[0] in ("heads", "tails") else None
            if bet is None:
                await say("Use: !flip <heads|tails> <bet>")
            else:
                side = random.choice(["heads", "tails"])
                me["points"] += bet if side == args[0] else -bet
                await self.highrise.chat(f"🪙 {side}! {user.username} {'wins' if side == args[0] else 'loses'} {bet}.")
        elif cmd == "!bj":
            bet = bet_from(args[0]) if args else None
            if user.id in self.tables:
                await say("Finish your hand first: !hit or !stand")
            elif bet is None:
                await say("Use: !bj <bet>")
            else:
                t = {"bet": bet, "you": [random.choice(CARDS), random.choice(CARDS)], "dealer": [random.choice(CARDS)]}
                self.tables[user.id] = t
                await say(f"🃏 You: {t['you']} ({hand_value(t['you'])}). Dealer shows {t['dealer'][0]}. !hit or !stand")
        elif cmd in ("!hit", "!stand") and user.id in self.tables:
            t = self.tables[user.id]
            if cmd == "!hit":
                t["you"].append(random.choice(CARDS))
                if hand_value(t["you"]) <= 21:
                    await say(f"🃏 You: {t['you']} ({hand_value(t['you'])}). !hit or !stand")
                    save("points.json", players)
                    return
            del self.tables[user.id]
            you = hand_value(t["you"])
            while hand_value(t["dealer"]) < 17:
                t["dealer"].append(random.choice(CARDS))
            dealer = hand_value(t["dealer"])
            won = you <= 21 and (dealer > 21 or you > dealer)
            tie = you <= 21 and you == dealer
            me["points"] += 0 if tie else t["bet"] if won else -t["bet"]
            result = "tie" if tie else f"wins {t['bet']}" if won else f"loses {t['bet']}"
            await self.highrise.chat(f"🃏 {user.username} {you} vs dealer {dealer}: {result}!")
        elif cmd == "!top":
            best = sorted(players.values(), key=lambda p: p["points"], reverse=True)[:5]
            for part in chunks("🏆 Top players\n" + "\n".join(f"{i + 1}. {p['name']} — {p['points']}" for i, p in enumerate(best))):
                await self.highrise.chat(part)
        elif cmd == "!help":
            await self.highrise.chat("🎰 Points only, never gold: !points, !daily, !slots <bet>, !flip <heads|tails> <bet>, !bj <bet>, !top")
        save("points.json", players)
