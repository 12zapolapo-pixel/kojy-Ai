/**
 * Step 28: the live room panel. The launcher (run for real against a stand-in
 * SDK) takes commands on fd 4 — say, whisper, emote, walk, look — does them in
 * the room, and answers on the side channel; chat lines are reported for the
 * live chat; "!spot NAME" from the room's owner saves where they stand.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LAUNCHER, roomLine } from "../../../apps/runner/src/supervisor.js";
import { roomCommandFrom } from "../../../apps/runner/src/roomPanel.js";

const hasPython = spawnSync("python3", ["-c", "import asyncio; asyncio.TaskGroup"]).status === 0;
const test = hasPython ? it : it.skip;
const dir = mkdtempSync(path.join(tmpdir(), "kojy-room-"));

beforeAll(() => {
  mkdirSync(path.join(dir, "highrise"));
  mkdirSync(path.join(dir, "aiohttp"));
  writeFileSync(path.join(dir, "aiohttp", "__init__.py"), "class ClientSession:\n    async def _ws_connect(self, url):\n        return 'socket'\n");
  writeFileSync(path.join(dir, "highrise", "__init__.py"), `
class BaseBot:
    async def on_start(self, session_metadata):
        pass
    async def on_chat(self, user, message):
        pass
class Highrise:
    async def chat(self, message):
        print("ROOM-CHAT", message, flush=True)
    async def send_whisper(self, user_id, message):
        print("ROOM-WHISPER", user_id, message, flush=True)
`);
  writeFileSync(path.join(dir, "highrise", "models.py"), `
class Position:
    def __init__(self, x, y, z, facing="FrontRight"):
        self.x, self.y, self.z, self.facing = x, y, z, facing
class Error:
    def __init__(self, message):
        self.message = message
`);
  writeFileSync(path.join(dir, "highrise", "__main__.py"), `
import asyncio
from highrise import Highrise
from highrise.models import Position, Error
class BotDefinition:
    def __init__(self, bot, room_id, api_token):
        self.bot = bot
class User:
    def __init__(self, id, name):
        self.id = id
        self.username = name
class Answer:
    def __init__(self, content):
        self.content = content
class Room:
    room_name = "Test Lounge"
    owner_id = "owner-1"
class Meta:
    connection_id = "c1"
    user_id = "bot-1"
    room_info = Room()
OWNER = User("owner-1", "japalo")
class Chat(Highrise):
    async def get_room_users(self):
        return Answer([(OWNER, Position(4.5, 0.0, 7.25, "FrontLeft")), (User("bot-1", "bot"), Position(0, 0, 0))])
    async def send_emote(self, emote_id, target=None):
        if emote_id == "emote-nope":
            return Error("Emote not found")
        print("ROOM-EMOTE", emote_id, target, flush=True)
    async def walk_to(self, pos):
        print("ROOM-WALK", pos.x, pos.y, pos.z, pos.facing, flush=True)
async def main(definitions):
    bot = definitions[0].bot
    bot.highrise = Chat()
    await bot.on_start(Meta())
    await asyncio.sleep(0.3)
    await bot.on_chat(User("v-1", "visitor"), "hello bot")
    await bot.on_chat(OWNER, "!spot stage")
    await asyncio.sleep(3600)
`);
  writeFileSync(path.join(dir, "roombot.py"), "from highrise import BaseBot\nclass Room(BaseBot):\n    async def on_chat(self, user, message):\n        pass\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(commands: object[]): Promise<{ out: string; events: Record<string, unknown>[] }> {
  return new Promise((resolve) => {
    const child = spawn("python3", [LAUNCHER], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", PYTHONPATH: dir, PYTHONUNBUFFERED: "1", KOJY_ENTRY: "roombot:Room", HIGHRISE_ROOM_ID: "r", HIGHRISE_BOT_TOKEN: "t", KOJY_WATCHDOG: "off", KOJY_ROOM_FD: "4" },
      stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
    });
    let out = ""; let side = "";
    child.stdout!.on("data", (d) => (out += d));
    (child.stdio[3] as NodeJS.ReadableStream).on("data", (d) => (side += d));
    const cmds = child.stdio[4] as NodeJS.WritableStream;
    setTimeout(() => { for (const c of commands) cmds.write(`${JSON.stringify(c)}\n`); }, 1200);
    setTimeout(() => child.kill("SIGKILL"), 3500);
    child.on("close", () => resolve({ out, events: side.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) }));
  });
}

describe("room panel (step 28)", () => {
  test("says, whispers, emotes, walks and looks in the room, and reports the chat and spots", async () => {
    const r = await run([
      { req: "1", op: "say", text: "Welcome everyone!" },
      { req: "2", op: "whisper", user: "v-1", text: "psst" },
      { req: "3", op: "emote", emote: "emote-wave", user: "v-1" },
      { req: "4", op: "emote", emote: "emote-nope" },
      { req: "5", op: "walk", spot: "stage" },
      { req: "6", op: "look" },
    ]);
    expect(r.out).toContain("ROOM-CHAT Welcome everyone!");
    expect(r.out).toContain("ROOM-WHISPER v-1 psst");
    expect(r.out).toContain("ROOM-EMOTE emote-wave v-1");
    expect(r.out).toContain("ROOM-WALK 4.5 0.0 7.25 FrontLeft");
    expect(r.out).toContain('ROOM-WHISPER owner-1 Saved spot "stage"');
    const replies = Object.fromEntries(r.events.filter((e) => e.k === "room_reply").map((e) => [e.req, e]));
    expect(replies["1"]).toMatchObject({ ok: true });
    expect(replies["4"]).toMatchObject({ ok: false, msg: "Highrise said: Emote not found" });
    expect(replies["6"]).toMatchObject({ ok: true, room: "Test Lounge", users: [{ id: "owner-1", n: "japalo", p: { x: 4.5, z: 7.25 } }], spots: { stage: { x: 4.5, y: 0, z: 7.25, facing: "FrontLeft" } } });
    const said = r.events.filter((e) => e.k === "said").map((e) => [e.n, e.t]);
    expect(said).toContainEqual(["visitor", "hello bot"]);
    expect(said).toContainEqual([null, "Welcome everyone!"]);
    expect(JSON.parse(readFileSync(path.join(dir, "data", "spots.json"), "utf8"))).toHaveProperty("stage");
  }, 10_000);

  it("checks the website's commands before they reach the bot", () => {
    expect(roomCommandFrom({ op: "say", text: "hi", extra: 1 })).toEqual({ op: "say", text: "hi" });
    expect(roomCommandFrom({ op: "emote", emote: "x y" })).toBe("Not an emote id.");
    expect(roomCommandFrom({ op: "rm -rf" })).toBe("Unknown room command.");
    expect(roomLine({ k: "said", n: "a", t: "hey" }, 5)).toEqual({ at: 5, kind: "said", who: "a", text: "hey" });
    expect(roomLine({ k: "reply" })).toBeNull();
  });
});
