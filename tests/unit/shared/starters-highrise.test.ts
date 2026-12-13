/**
 * Step 29: the nine new Highrise starters, each run for real (python3)
 * against a stand-in SDK that records what the bot does in the room.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BOT_TEMPLATES } from "../../../packages/shared/src/projects/templates.js";

const hasPython = spawnSync("python3", ["-c", "import asyncio; asyncio.TaskGroup"]).status === 0;
const test = hasPython ? it : it.skip;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const SDK = `
class BaseBot:
    async def on_start(self, session_metadata): pass
class Highrise: pass
`;
const MODELS = `
class User:
    def __init__(self, id, username): self.id, self.username = id, username
class Position:
    def __init__(self, x, y, z, facing="FrontRight"): self.x, self.y, self.z, self.facing = x, y, z, facing
class AnchorPosition: pass
class CurrencyItem:
    def __init__(self, type, amount): self.type, self.amount = type, amount
class Item: pass
class Error:
    def __init__(self, message): self.message = message
class SessionMetadata: pass
`;
const DRIVER = `
import asyncio, json, os, sys, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from highrise.models import User, Position, CurrencyItem

class Radio(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, body):
        data = json.dumps(body).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        self.answer({"playing": {"title": "Sunrise", "artist": "Lofi Kid"}, "queue": [{"title": "Rain", "artist": "Mo"}]})
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); body = json.loads(self.rfile.read(n) or b"{}")
        assert self.headers.get("Authorization") == "Bearer radio-key"
        self.answer({"track": {"title": body.get("query"), "artist": "X"}, "position": 2} if self.path.endswith("/request") else {"skipped": True})
server = HTTPServer(("127.0.0.1", 0), Radio)
threading.Thread(target=server.serve_forever, daemon=True).start()
os.environ["KOJY_RADIO_URL"] = f"http://127.0.0.1:{server.server_port}/radio/x"
os.environ["KOJY_RADIO_TOKEN"] = "radio-key"

import importlib
bot_module = importlib.import_module("bot")
OWNER, ANN, BOT = User("owner", "Japalo"), User("u2", "Ann"), User("bot", "Bot")
ACTIONS = []
class Room:
    def __init__(self): self.pos = {"owner": Position(5, 0, 5), "u2": Position(1, 0, 1), "bot": Position(0, 0, 0)}
    async def chat(self, m): ACTIONS.append("say: " + m)
    async def send_whisper(self, uid, m): ACTIONS.append(f"whisper {uid}: " + m)
    async def send_emote(self, e, uid=None): ACTIONS.append(f"emote {e} {uid}")
    async def react(self, r, uid): ACTIONS.append(f"react {r} {uid}")
    async def walk_to(self, p): ACTIONS.append(f"walk {p.x},{p.z}")
    async def teleport(self, uid, p): ACTIONS.append(f"teleport {uid} {p.x},{p.z}")
    async def get_room_users(self):
        class A: pass
        a = A(); a.content = [(OWNER, self.pos["owner"]), (ANN, self.pos["u2"]), (BOT, self.pos["bot"])]
        return a
class Meta:
    user_id = "bot"
    class room_info:
        owner_id = "owner"
        room_name = "Test"

async def main():
    bot = getattr(bot_module, sys.argv[1])()
    bot.highrise = Room()
    await bot.on_start(Meta())
    for step in json.loads(sys.argv[2]):
        kind, who = step[0], {"owner": OWNER, "ann": ANN}.get(step[1], ANN)
        if kind == "chat": await bot.on_chat(who, step[2])
        elif kind == "tip": await bot.on_tip(who, BOT, CurrencyItem("gold", step[2]))
        elif kind == "move": await bot.on_user_move(who, Position(step[2], 0, step[3]))
        elif kind == "emote": await bot.on_emote(who, "emote-wave", None)
        elif kind == "join": await bot.on_user_join(who, Position(1, 0, 1))
        elif kind == "sleep": await asyncio.sleep(step[2])
    print(json.dumps(ACTIONS))
asyncio.run(main())
`;

type Step = [string, string, ...(string | number)[]];
function play(id: string, steps: Step[]): string[] {
  const t = BOT_TEMPLATES.find((x) => x.id === id)!;
  const dir = mkdtempSync(path.join(tmpdir(), `starter-${id}-`));
  dirs.push(dir);
  mkdirSync(path.join(dir, "highrise"));
  writeFileSync(path.join(dir, "highrise", "__init__.py"), SDK);
  writeFileSync(path.join(dir, "highrise", "models.py"), MODELS);
  writeFileSync(path.join(dir, "bot.py"), t.files["bot.py"]!);
  writeFileSync(path.join(dir, "driver.py"), DRIVER);
  const out = execFileSync("python3", ["driver.py", t.entrypoint.split(":")[1]!, JSON.stringify(steps)], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, PYTHONPATH: dir } });
  return JSON.parse(out.trim().split("\n").pop()!) as string[];
}
const joined = (a: string[]) => a.join("\n");

describe("the nine new Highrise starters (step 29)", () => {
  it("are all there, each with its class and a help line", () => {
    for (const id of ["radio", "teleport", "casino", "vip", "follow", "tipgoal", "quests", "leveling", "giveaway"]) {
      const t = BOT_TEMPLATES.find((x) => x.id === id);
      expect(t, id).toBeDefined();
      expect(t!.files["bot.py"]).toContain("!help");
      expect(t!.files["bot.py"]).not.toContain("#COMMON#");
    }
    expect(BOT_TEMPLATES.filter((t) => t.platform === "highrise").length).toBe(18);
  });

  test("DJ / Radio queues, shows what's playing, and only the owner skips", () => {
    const a = joined(play("radio", [["chat", "ann", "!play chill lofi"], ["chat", "ann", "!np"], ["chat", "ann", "!queue"], ["chat", "ann", "!skip"], ["chat", "owner", "!skip"]]));
    expect(a).toContain("say: 🎵 Ann added chill lofi — X (#2 in line)");
    expect(a).toContain("Now playing: Sunrise — Lofi Kid");
    expect(a).toContain("1. Rain — Mo");
    expect(a).toContain("whisper u2: Only the room owner can skip.");
    expect(a).toContain("say: ⏭️ Skipped.");
  });

  test("Teleport saves spots, moves people there, and keeps locked spots for the owner", () => {
    const a = play("teleport", [["chat", "owner", "!setspot stage"], ["chat", "ann", "!tp stage"], ["chat", "owner", "!lock stage"], ["chat", "ann", "!tp stage"], ["chat", "owner", "!tp stage @ann"], ["chat", "ann", "!spots"]]);
    expect(a).toContain("teleport u2 5,5");
    expect(a).toContain("whisper u2: stage is owner-only.");
    expect(a.filter((x) => x === "teleport u2 5,5")).toHaveLength(2);
    expect(joined(a)).toContain("Spots: stage 🔒");
  });

  test("Casino plays for points only, checks bets, and blackjack ends a hand", () => {
    const a = joined(play("casino", [["chat", "ann", "!points"], ["chat", "ann", "!slots 99999"], ["chat", "ann", "!slots 10"], ["chat", "ann", "!flip heads 5"], ["chat", "ann", "!bj 20"], ["chat", "ann", "!stand"], ["chat", "ann", "!top"]]));
    expect(a).toContain("You have 500 points.");
    expect(a).toContain("Use: !slots <bet>");
    expect(a).toMatch(/Ann (wins|loses) \d+!/);
    expect(a).toMatch(/🃏 Ann \d+ vs dealer \d+: (tie|wins 20|loses 20)!/);
    expect(a).not.toMatch(/gold/i);
  });

  test("VIP gate lists VIPs and moves non-VIPs out of the VIP area", () => {
    const a = play("vip", [["chat", "owner", "!vipspot"], ["move", "ann", 5.5, 5], ["chat", "owner", "!addvip @Ann"], ["move", "ann", 5.5, 5], ["chat", "ann", "!vip"], ["move", "owner", 5, 5]]);
    expect(a.filter((x) => x.startsWith("teleport u2"))).toHaveLength(1);
    expect(joined(a)).toContain("Ann is now a VIP!");
    expect(joined(a)).toContain("whisper u2: You're a VIP ⭐");
  });

  test("Follow me walks after the person until !stop", () => {
    const a = play("follow", [["chat", "ann", "!follow"], ["move", "ann", 3, 4], ["chat", "ann", "!stop"], ["move", "ann", 8, 8]]);
    expect(a).toContain("walk 4.0,4");
    expect(a).not.toContain("walk 9.0,8");
  });

  test("Tip goals fill the bar, thank tippers with an emote and announce the goal", () => {
    const a = joined(play("tipgoal", [["chat", "owner", "!setgoal 100 new DJ booth"], ["tip", "ann", 60], ["tip", "ann", 50], ["chat", "ann", "!toptips"]]));
    expect(a).toContain("emote emote-bow u2");
    expect(a).toContain("▰▰▰▰▰▰▱▱▱▱ 60/100g");
    expect(a).toContain("GOAL REACHED: new DJ booth");
    expect(a).toContain("1. Ann — 110g");
  });

  test("Quests track today's tasks and pay out once", () => {
    const steps: Step[] = [...Array.from({ length: 10 }, (): Step => ["chat", "ann", "hello"]), ["emote", "ann"], ["emote", "ann"], ["emote", "ann"], ["chat", "ann", "!hi @Bob"], ["chat", "ann", "!hi @Cy"], ["chat", "ann", "!claim"], ["chat", "ann", "!claim"], ["chat", "ann", "!qpoints"]];
    const a = joined(play("quests", steps));
    expect(a).toMatch(/Ann claimed \d+ quest points!/);
    expect(a).toContain("Already claimed today.");
  });

  test("Leveling gives XP for chat (with a cooldown) and shows levels", () => {
    const a = joined(play("leveling", [["chat", "ann", "hi"], ["chat", "ann", "again"], ["chat", "ann", "!level"], ["chat", "ann", "!leaderboard"]]));
    expect(a).toMatch(/Ann: level 0 \(([5-9]|1[0-5])\/50 XP to the next\)/);
    expect(a).toContain("1. Ann — level 0");
  });

  test("Giveaway takes entries once and draws a winner", () => {
    const a = joined(play("giveaway", [["chat", "ann", "!join"], ["chat", "owner", "!giveaway 5 a VIP pass"], ["chat", "ann", "!join"], ["chat", "ann", "!join"], ["chat", "ann", "!entries"], ["chat", "owner", "!draw"]]));
    expect(a).toContain("There's no giveaway right now.");
    expect(a).toContain("You're already in!");
    expect(a).toContain("1 in the draw for a VIP pass");
    expect(a).toContain("The winner of a VIP pass is Ann!");
  });
});
