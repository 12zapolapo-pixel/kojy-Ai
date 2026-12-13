"""Teleport: named spots people can jump to, and owner-only areas.

Commands: !spots, !tp <spot>, !tp <spot> @name (owner), !setspot <name> (owner),
!delspot <name> (owner), !lock <spot> / !unlock <spot> (owner: owner-only spot)
Spots are saved in data/spots.json — the same file KojyAI's "!spot NAME" writes.
Needs moderator rights in the room to move people.
"""
from highrise import BaseBot
from highrise.models import Error, Position, SessionMetadata, User

#COMMON#


class TeleportBot(BaseBot):
    owner_id = ""

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        print("Teleport bot is ready", flush=True)

    async def where(self, user_id: str):
        room = await self.highrise.get_room_users()
        if isinstance(room, Error):
            return None, []
        pos = next((p for u, p in room.content if u.id == user_id), None)
        return (pos if isinstance(pos, Position) else None), room.content

    async def on_chat(self, user: User, message: str) -> None:
        parts = message.strip().split()
        if not parts:
            return
        cmd, args = parts[0].lower(), parts[1:]
        owner = user.id == self.owner_id
        spots = load("spots.json", {})
        locked = set(load("locked_spots.json", []))
        if cmd == "!spots":
            names = [f"{n}{' 🔒' if n in locked else ''}" for n in sorted(spots)]
            await self.highrise.chat("📍 Spots: " + (", ".join(names) if names else "none yet (owner: !setspot <name>)"))
        elif cmd == "!tp" and args:
            name = args[0].lower()
            spot = spots.get(name)
            if not spot:
                await self.highrise.send_whisper(user.id, f"No spot called {name}. Try !spots")
                return
            if name in locked and not owner:
                await self.highrise.send_whisper(user.id, f"{name} is owner-only.")
                return
            target_id = user.id
            if len(args) > 1:
                if not owner:
                    await self.highrise.send_whisper(user.id, "Only the owner can move other people.")
                    return
                _, people = await self.where(user.id)
                who = args[1].lstrip("@").lower()
                found = next((u for u, _ in people if u.username.lower() == who), None)
                if not found:
                    await self.highrise.send_whisper(user.id, f"{args[1]} isn't in the room.")
                    return
                target_id = found.id
            result = await self.highrise.teleport(target_id, Position(spot["x"], spot["y"], spot["z"], spot.get("facing", "FrontRight")))
            if isinstance(result, Error):
                await self.highrise.send_whisper(user.id, "I can't move people here — make me a moderator in the room settings.")
        elif cmd == "!setspot" and args and owner:
            pos, _ = await self.where(user.id)
            if pos is None:
                await self.highrise.send_whisper(user.id, "Stand on the floor (not on furniture) and try again.")
                return
            spots[args[0].lower()] = {"x": pos.x, "y": pos.y, "z": pos.z, "facing": pos.facing}
            save("spots.json", spots)
            await self.highrise.send_whisper(user.id, f"Saved spot {args[0].lower()}.")
        elif cmd == "!delspot" and args and owner:
            spots.pop(args[0].lower(), None)
            save("spots.json", spots)
            await self.highrise.send_whisper(user.id, f"Removed {args[0].lower()}.")
        elif cmd in ("!lock", "!unlock") and args and owner:
            (locked.add if cmd == "!lock" else locked.discard)(args[0].lower())
            save("locked_spots.json", sorted(locked))
            await self.highrise.send_whisper(user.id, f"{args[0].lower()} is now {'owner-only' if cmd == '!lock' else 'open to all'}.")
        elif cmd == "!help":
            await self.highrise.chat("📍 !spots, !tp <spot>. Owner: !setspot, !delspot, !lock, !unlock, !tp <spot> @name")
