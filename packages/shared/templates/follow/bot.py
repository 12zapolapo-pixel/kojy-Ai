"""Follow me: the bot walks after someone around the room.

Commands: !follow (follow me), !follow @name (owner), !stop, !come (walk to me)
"""
from highrise import BaseBot
from highrise.models import Error, Position, SessionMetadata, User

#COMMON#


class FollowBot(BaseBot):
    owner_id = ""
    my_id = ""
    following = ""   # the user id the bot follows ("" = nobody)

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        self.my_id = session_metadata.user_id
        print("Follow bot is ready", flush=True)

    async def walk_near(self, pos: Position) -> None:
        # One step beside them, not on top of them.
        await self.highrise.walk_to(Position(pos.x + 1.0, pos.y, pos.z, pos.facing))

    async def on_user_move(self, user: User, pos) -> None:
        if user.id == self.following and isinstance(pos, Position):
            await self.walk_near(pos)

    async def on_user_leave(self, user: User) -> None:
        if user.id == self.following:
            self.following = ""
            await self.highrise.chat(f"{user.username} left — I'll stay here.")

    async def on_chat(self, user: User, message: str) -> None:
        parts = message.strip().split()
        if not parts:
            return
        cmd, args = parts[0].lower(), parts[1:]
        if cmd == "!follow":
            target = user
            if args:
                if user.id != self.owner_id:
                    await self.highrise.send_whisper(user.id, "Only the owner can make me follow someone else.")
                    return
                room = await self.highrise.get_room_users()
                name = args[0].lstrip("@").lower()
                target = None if isinstance(room, Error) else next((u for u, _ in room.content if u.username.lower() == name), None)
                if target is None:
                    await self.highrise.send_whisper(user.id, f"{args[0]} isn't in the room.")
                    return
            self.following = target.id
            await self.highrise.chat(f"👣 Following {target.username}! (!stop to stop)")
        elif cmd == "!stop":
            if self.following and (user.id in (self.following, self.owner_id)):
                self.following = ""
                await self.highrise.chat("🛑 Stopped following.")
        elif cmd == "!come":
            room = await self.highrise.get_room_users()
            pos = None if isinstance(room, Error) else next((p for u, p in room.content if u.id == user.id), None)
            if isinstance(pos, Position):
                await self.walk_near(pos)
            else:
                await self.highrise.send_whisper(user.id, "I can't reach you there (are you sitting?).")
        elif cmd == "!help":
            await self.highrise.chat("👣 !follow, !stop, !come. Owner: !follow @name")
