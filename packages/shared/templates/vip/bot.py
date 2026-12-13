"""VIP gate: a VIP list and a VIP-only area of the room.

Commands: !vip (am I VIP?), !viplist. Owner: !addvip @name, !delvip @name,
!vipspot (stand at the VIP area's entrance spot), !vipzone <radius>
Non-VIPs who walk into the VIP area are moved back out. Needs moderator rights.
"""
import math

from highrise import BaseBot
from highrise.models import AnchorPosition, Error, Position, SessionMetadata, User

#COMMON#

KICK_TO = Position(0.5, 0.0, 0.5, "FrontRight")   # where non-VIPs are sent (change to your door)


class VipBot(BaseBot):
    owner_id = ""
    my_id = ""

    async def on_start(self, session_metadata: SessionMetadata) -> None:
        self.owner_id = session_metadata.room_info.owner_id
        self.my_id = session_metadata.user_id
        print("VIP bot is ready", flush=True)

    def is_vip(self, user_id: str) -> bool:
        return user_id == self.owner_id or user_id in load("vips.json", {})

    async def on_user_join(self, user: User, position) -> None:
        if self.is_vip(user.id):
            await self.highrise.chat(f"⭐ VIP {user.username} has arrived!")

    async def on_user_move(self, user: User, pos) -> None:
        zone = load("vip_zone.json", None)
        if not zone or not isinstance(pos, Position) or user.id == self.my_id or self.is_vip(user.id):
            return
        if math.dist((pos.x, pos.z), (zone["x"], zone["z"])) <= zone["radius"]:
            result = await self.highrise.teleport(user.id, KICK_TO)
            if not isinstance(result, Error):
                await self.highrise.send_whisper(user.id, "That area is for VIPs only ⭐")

    async def on_chat(self, user: User, message: str) -> None:
        parts = message.strip().split()
        if not parts:
            return
        cmd, args = parts[0].lower(), parts[1:]
        vips = load("vips.json", {})
        owner = user.id == self.owner_id
        if cmd == "!vip":
            await self.highrise.send_whisper(user.id, "You're a VIP ⭐" if self.is_vip(user.id) else "You're not on the VIP list.")
        elif cmd == "!viplist":
            await self.highrise.chat("⭐ VIPs: " + (", ".join(sorted(vips.values())) or "nobody yet"))
        elif cmd in ("!addvip", "!delvip") and owner and args:
            name = args[0].lstrip("@").lower()
            if cmd == "!delvip":
                vips = {k: v for k, v in vips.items() if v.lower() != name}
                save("vips.json", vips)
                await self.highrise.send_whisper(user.id, f"Removed {name}.")
                return
            room = await self.highrise.get_room_users()
            found = None if isinstance(room, Error) else next((u for u, _ in room.content if u.username.lower() == name), None)
            if not found:
                await self.highrise.send_whisper(user.id, f"{args[0]} needs to be in the room.")
                return
            vips[found.id] = found.username
            save("vips.json", vips)
            await self.highrise.chat(f"⭐ {found.username} is now a VIP!")
        elif cmd == "!vipspot" and owner:
            room = await self.highrise.get_room_users()
            pos = None if isinstance(room, Error) else next((p for u, p in room.content if u.id == user.id), None)
            if not isinstance(pos, Position):
                await self.highrise.send_whisper(user.id, "Stand on the floor in the VIP area and try again.")
                return
            zone = load("vip_zone.json", {"radius": 3})
            save("vip_zone.json", {"x": pos.x, "z": pos.z, "radius": zone.get("radius", 3)})
            await self.highrise.send_whisper(user.id, f"VIP area set here (radius {zone.get('radius', 3)}). Change it with !vipzone <radius>.")
        elif cmd == "!vipzone" and owner and args and args[0].replace(".", "", 1).isdigit():
            zone = load("vip_zone.json", None)
            if not zone:
                await self.highrise.send_whisper(user.id, "Set the VIP area first with !vipspot.")
                return
            zone["radius"] = min(float(args[0]), 30.0)
            save("vip_zone.json", zone)
            await self.highrise.send_whisper(user.id, f"VIP area radius is now {zone['radius']}.")
        elif cmd == "!help":
            await self.highrise.chat("⭐ !vip, !viplist. Owner: !addvip @name, !delvip @name, !vipspot, !vipzone <radius>")
