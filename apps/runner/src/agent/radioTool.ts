/**
 * Step 29: connect_radio — gives any bot KojyAI's radio. Writes kojy_radio.py
 * (play, now_playing, queue, skip, clear: async, never raise) and says how to
 * wire the commands and put the station in the Highrise room.
 * OWNERSHIP: apps/runner/src/agent
 */
export const RADIO_MODULE = `"""KojyAI Radio for this bot (written by Kojy's connect_radio).

KojyAI gives every bot KOJY_RADIO_URL and KOJY_RADIO_TOKEN. Songs come from
Jamendo's free library (JAMENDO_CLIENT_ID in Secrets). Every function is
async and returns (ok, text) — text is ready to say in chat; none raises.
"""
import asyncio
import json
import os
import urllib.error
import urllib.request

RADIO = os.environ.get("KOJY_RADIO_URL", "")
TOKEN = os.environ.get("KOJY_RADIO_TOKEN", "")


def _call(path, body=None):
    if not RADIO:
        return False, {"error": "The radio only works when the bot runs on KojyAI."}
    req = urllib.request.Request(RADIO + path, method="POST" if body is not None else "GET")
    if body is not None:
        req.data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
        req.add_header("Authorization", "Bearer " + TOKEN)
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            return True, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return False, json.loads(e.read() or b"{}")
        except ValueError:
            return False, {"error": f"The radio answered HTTP {e.code}."}
    except Exception as e:
        return False, {"error": f"The radio couldn't be reached ({e})."}


def _song(t):
    return f"{t['title']} — {t['artist']}" if t else "nothing"


async def play(query, user=""):
    ok, r = await asyncio.to_thread(_call, "/request", {"query": str(query)[:100], "user": str(user)[:40]})
    return (True, f"🎵 Added {_song(r.get('track'))} (#{r.get('position')} in line)") if ok else (False, r.get("error", "Couldn't add that."))


async def now_playing():
    ok, r = await asyncio.to_thread(_call, "/now")
    return (True, f"🎶 Now playing: {_song(r.get('playing'))}") if ok else (False, r.get("error", "The radio isn't on."))


async def queue():
    ok, r = await asyncio.to_thread(_call, "/now")
    if not ok:
        return False, r.get("error", "The radio isn't on.")
    songs = [f"{i + 1}. {_song(t)}" for i, t in enumerate(r.get("queue", [])[:8])]
    return True, "📻 Up next\\n" + ("\\n".join(songs) if songs else "The queue is empty.")


async def skip():
    ok, r = await asyncio.to_thread(_call, "/skip", {})
    return (True, "⏭️ Skipped.") if ok and r.get("skipped") else (False, r.get("error", "Nothing to skip."))


async def clear():
    ok, r = await asyncio.to_thread(_call, "/clear", {})
    return (True, f"Cleared {r.get('removed', 0)} songs.") if ok else (False, r.get("error", "Couldn't clear."))
`;

export function radioHowTo(highrise: boolean, siteUrl: string | null, uuid: string): string {
  const pls = siteUrl ? `${siteUrl}/api/radio/${uuid}.pls` : `<site>/api/radio/${uuid}.pls`;
  return [
    "Wrote kojy_radio.py. In the bot: `import kojy_radio`, then in its command handling, e.g.",
    "  ok, text = await kojy_radio.play(arg, user.username)   # !play <song or style>",
    "  ok, text = await kojy_radio.now_playing()               # !np",
    "  ok, text = await kojy_radio.queue()                     # !queue",
    "  ok, text = await kojy_radio.skip()                      # !skip (owner only)",
    "and say `text` back. Add the commands to the bot's help.",
    highrise ? `The owner puts the station in the room once: Highrise → room settings → Radio → custom URL ${pls} (also shown in KojyAI's Room tab → Radio).` : `The station's stream: ${pls.replace(/\.pls$/, "/stream.mp3")}.`,
    "Songs come from Jamendo: if the radio says it isn't set up, ask the owner for JAMENDO_CLIENT_ID (free at developer.jamendo.com) with request_secrets.",
  ].join("\n");
}
