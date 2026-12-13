"""Runs a python-telegram-bot (v20+) bot against a fake Telegram, for Kojy's test_telegram.

Run by the runner in a COPY of the project, with the bot's virtualenv and
user, and a fake TELEGRAM_TOKEN:
    KOJY_TELEGRAM_TEST='{"steps": [...]}' python telegramtest.py main.py
    KOJY_TELEGRAM_TEST='{"steps": [...]}' python telegramtest.py -m package.module

The bot's own start-up code runs as usual (handlers, post_init), but it
never reaches Telegram: every Bot API call goes to the fake here, and
run_polling (or updater.start_polling) runs the steps instead, then exits.
Each step is an update as Telegram would send it, in a test group (or a
private chat with "chat": "private"):
    {"command": "/warn @bob spamming", "user": "amy"}   a command message
    {"command": "/ban", "reply_to": "bob"}              ... replying to bob's message
    {"message": "hello everyone", "user": "bob"}        a plain message
    {"click": "Rules"}                                  a button on the bot's last message (callback query)
    {"member_join": "carol"}                            someone joins the group
Users are group admins unless the step says "admin": false.
With "serve": true it then reads more steps, one JSON per line, from stdin
(the browser's test room), and prints step_done after each.

Prints one line per event (the same kinds as the fake Discord):
    ready   the bot is set up: its commands
    sent    the bot sent, edited, or answered a button with a popup
    action  the bot did something else (banned, deleted a message, pinned...)
    error   a step failed (with the bot's own traceback), or the test couldn't run
    note    worth knowing (a call the fake doesn't model, a button nobody answered)
    done    the end
"""

from __future__ import annotations

import asyncio
import json
import os
import runpy
import sys
import time
import traceback
import zlib

SPEC = json.loads(os.environ.get("KOJY_TELEGRAM_TEST") or "{}")
STEPS = SPEC.get("steps") or []
CURRENT = {"step": -1}
STATE: dict = {"app": None, "started": False, "last": None, "answered": True, "msg": 5000, "update": 1}
BOT_USER = {"id": 999000, "is_bot": True, "first_name": "KojyTestBot", "username": "kojy_test_bot",
            "can_join_groups": True, "can_read_all_group_messages": False, "supports_inline_queries": False}
GROUP = {"id": -1001000, "type": "supergroup", "title": "Test group"}
ADMINS: set = set()

SEND = {"sendMessage", "sendPhoto", "sendDocument", "sendAnimation", "sendSticker", "sendVideo", "sendAudio",
        "sendVoice", "sendPoll", "sendDice", "sendLocation", "sendContact", "sendVenue", "sendMediaGroup", "copyMessage", "forwardMessage"}
EDIT = {"editMessageText", "editMessageCaption", "editMessageReplyMarkup", "editMessageMedia"}
QUIET = {"getUpdates", "deleteWebhook", "setWebhook", "setMyCommands", "deleteMyCommands", "getMyCommands", "setMyDescription",
         "setMyShortDescription", "setMyName", "setChatMenuButton", "sendChatAction", "close", "logOut", "getWebhookInfo"}
ACTIONS = {
    "banChatMember": "banned {user_id}", "unbanChatMember": "unbanned {user_id}", "restrictChatMember": "muted/restricted {user_id}",
    "promoteChatMember": "promoted {user_id}", "deleteMessage": "deleted a message", "deleteMessages": "deleted messages",
    "pinChatMessage": "pinned a message", "unpinChatMessage": "unpinned a message", "setChatTitle": "renamed the chat to {title}",
    "setChatDescription": "changed the chat description", "leaveChat": "left the chat", "approveChatJoinRequest": "approved a join request",
    "declineChatJoinRequest": "declined a join request", "setChatPermissions": "changed the chat's permissions",
}


def emit(**event) -> None:
    print("KOJY_EVENT " + json.dumps(event, default=str), flush=True)


def short_tb(exc: BaseException) -> str:
    lines = traceback.format_exception(type(exc), exc, exc.__traceback__)
    keep = [l for l in lines if "telegramtest.py" not in l and "/site-packages/" not in l]
    return "".join(keep[-12:]).strip()


def user(name: str) -> dict:
    name = str(name or "tester").lstrip("@")
    return {"id": 1000 + zlib.crc32(name.encode()) % 900000, "is_bot": False, "first_name": name.capitalize(), "username": name}


def chat_for(step: dict, who: dict) -> dict:
    if step.get("chat") == "private":
        return {"id": who["id"], "type": "private", "first_name": who["first_name"], "username": who["username"]}
    return GROUP


def plain(value):
    """Bot API data as JSON: telegram objects through to_dict()."""
    if hasattr(value, "to_dict"):
        return value.to_dict()
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def buttons(markup) -> list:
    rows = (markup or {}).get("inline_keyboard") or (markup or {}).get("keyboard") or []
    return [b if isinstance(b, dict) else {"text": str(b)} for row in rows for b in row]


def message_json(data: dict, text_key="text") -> dict:
    STATE["msg"] += 1
    chat_id = data.get("chat_id", GROUP["id"])
    chat = GROUP if str(chat_id) == str(GROUP["id"]) else {"id": chat_id if isinstance(chat_id, int) else 1, "type": "private", "first_name": "Tester"}
    msg = {"message_id": STATE["msg"], "date": int(time.time()), "chat": chat, "from": BOT_USER}
    if data.get(text_key) is not None:
        msg["text"] = str(data[text_key])
    if data.get("caption") is not None:
        msg["caption"] = str(data["caption"])
    if data.get("reply_markup"):
        msg["reply_markup"] = data["reply_markup"]
    return msg


def record_send(endpoint: str, data: dict, where: str) -> None:
    text = data.get("text") or data.get("caption") or ""
    media = "" if endpoint in ("sendMessage",) or endpoint in EDIT else f"[{endpoint[4:].lower() or 'media'}]"
    event = {"step": CURRENT["step"], "kind": "sent", "where": where, "content": " ".join(x for x in (str(text), media) if x)}
    labels = [b.get("text", "") for b in buttons(data.get("reply_markup"))]
    if labels:
        event["buttons"] = labels
    if str(data.get("chat_id")) not in ("None", str(GROUP["id"])):
        event["where"] = "dm" if where == "channel" else where
    emit(**event)


async def fake_post(self, endpoint, data, **_kwargs):
    data = plain(dict(data or {}))
    if endpoint == "getMe":
        return BOT_USER
    if endpoint in SEND:
        record_send(endpoint, data, "channel")
        msg = message_json(data)
        STATE["last"] = msg
        return [msg] if endpoint == "sendMediaGroup" else ({"message_id": msg["message_id"]} if endpoint == "copyMessage" else msg)
    if endpoint in EDIT:
        record_send(endpoint, data, "edit")
        msg = message_json(data)
        if data.get("reply_markup"):
            STATE["last"] = msg
        return msg
    if endpoint == "answerCallbackQuery":
        STATE["answered"] = True
        if data.get("text"):
            emit(step=CURRENT["step"], kind="sent", where="popup" if data.get("show_alert") else "toast", content=str(data["text"]))
        return True
    if endpoint == "getChatMember":
        uid = data.get("user_id")
        status = "administrator" if uid == BOT_USER["id"] or uid in ADMINS else "member"
        return {"status": status, "user": BOT_USER if uid == BOT_USER["id"] else {"id": uid, "is_bot": False, "first_name": "Member"},
                **({"can_be_edited": False, "is_anonymous": False, "can_manage_chat": True, "can_delete_messages": True, "can_manage_video_chats": True,
                    "can_restrict_members": True, "can_promote_members": False, "can_change_info": True, "can_invite_users": True,
                    "can_post_stories": False, "can_edit_stories": False, "can_delete_stories": False} if status == "administrator" else {})}
    if endpoint == "getChatAdministrators":
        return [{"status": "creator", "user": user("amy"), "is_anonymous": False}]
    if endpoint == "getChat":
        return {**GROUP, "accent_color_id": 0, "max_reaction_count": 11}
    if endpoint == "getChatMemberCount":
        return 5
    if endpoint in QUIET:
        return [] if endpoint in ("getUpdates", "getMyCommands") else True
    if endpoint in ACTIONS:
        emit(step=CURRENT["step"], kind="action", content=ACTIONS[endpoint].format_map({**{k: "?" for k in ("user_id", "title")}, **data}))
        return True
    emit(step=CURRENT["step"], kind="note", note=f"the fake Telegram doesn't model {endpoint} (it answered OK)")
    return True


def command_names(app) -> list:
    names = []
    for group in app.handlers.values():
        for h in group:
            for c in sorted(getattr(h, "commands", None) or []):
                names.append("/" + c)
    return names


def update_for(i: int, s: dict) -> dict | None:
    STATE["update"] += 1
    who = user(s.get("user") or "tester")
    if s.get("admin", True) is not False:
        ADMINS.add(who["id"])
    else:
        ADMINS.discard(who["id"])
    chat = chat_for(s, who)
    STATE["msg"] += 1
    base = {"message_id": STATE["msg"], "date": int(time.time()), "chat": chat, "from": who}
    if s.get("click"):
        last = STATE["last"]
        found = next((b for b in buttons((last or {}).get("reply_markup")) if b.get("text", "").strip().lower() == str(s["click"]).strip().lower()), None)
        if found is None:
            known = [b.get("text", "") for b in buttons((last or {}).get("reply_markup"))]
            emit(step=i, kind="error", error=f"no button called {s['click']!r} on the bot's last message", known=known)
            return None
        if "callback_data" not in found:
            # A reply-keyboard button: Telegram sends its text as a message.
            return {"update_id": STATE["update"], "message": {**base, "text": found.get("text", "")}}
        STATE["answered"] = False
        return {"update_id": STATE["update"], "callback_query": {"id": str(STATE["update"]), "from": who, "chat_instance": "1",
                                                                 "data": found["callback_data"], "message": last}}
    if s.get("member_join"):
        joined = user(s["member_join"])
        return {"update_id": STATE["update"], "message": {**base, "from": joined, "new_chat_members": [joined]}}
    text = str(s.get("command") or s.get("message") or "")
    msg = {**base, "text": text}
    if s.get("reply_to"):
        # Replying to someone's message: what /warn, /ban... act on.
        STATE["msg"] += 1
        msg["reply_to_message"] = {"message_id": STATE["msg"], "date": int(time.time()), "chat": chat, "from": user(s["reply_to"]), "text": "..."}
    if text.startswith("/"):
        msg["entities"] = [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]
    return {"update_id": STATE["update"], "message": msg}


async def run_one(app, i: int, s: dict) -> None:
    import telegram
    CURRENT["step"] = i
    raw = update_for(i, s)
    if raw is None:
        return
    try:
        update = telegram.Update.de_json(raw, app.bot)
        await asyncio.wait_for(app.process_update(update), 15)
        await asyncio.sleep(0.05)
        if "callback_query" in raw and not STATE["answered"]:
            emit(step=i, kind="note", note="the button was never answered (query.answer()): Telegram keeps showing a loading clock")
    except asyncio.TimeoutError:
        emit(step=i, kind="error", error="the bot took more than 15 seconds to handle this")
    except Exception as exc:  # noqa: BLE001
        emit(step=i, kind="error", error=short_tb(exc))


async def run_steps(app) -> None:
    async def on_error(update, context):
        if context.error is not None:
            emit(step=CURRENT["step"], kind="error", error=short_tb(context.error))
    app.add_error_handler(on_error)
    emit(kind="ready", prefix=command_names(app), slash=[])
    for i, s in enumerate(STEPS):
        await run_one(app, i, s)
    if SPEC.get("serve"):
        loop = asyncio.get_running_loop()
        i = len(STEPS)
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            try:
                step = json.loads(line)
            except ValueError:
                continue
            await run_one(app, i, step)
            emit(step=i, kind="step_done")
            i += 1


def finish() -> None:
    emit(kind="done")
    sys.stdout.flush()
    os._exit(0)


def install_fakes() -> None:
    import telegram
    from telegram import ext

    telegram.Bot._do_post = fake_post
    init = ext.Application.__init__

    def __init__(self, *a, **k):
        init(self, *a, **k)
        STATE["app"] = self
    ext.Application.__init__ = __init__

    async def go(app):
        STATE["started"] = True
        try:
            await app.initialize()
            if app.post_init:
                await app.post_init(app)
            await run_steps(app)
        except Exception as exc:  # noqa: BLE001
            emit(kind="error", step=-1, error="the bot failed while starting:\n" + short_tb(exc))
        finally:
            finish()

    def run_polling(self, *_a, **_k):
        asyncio.run(go(self))
    ext.Application.run_polling = run_polling
    ext.Application.run_webhook = run_polling

    async def start_polling(self, *_a, **_k):
        # async with app: await app.updater.start_polling() — the app is already initialized.
        STATE["started"] = True
        try:
            await run_steps(STATE["app"])
        finally:
            finish()
    ext.Updater.start_polling = start_polling
    ext.Updater.start_webhook = start_polling


def main() -> None:
    sys.path.insert(0, os.getcwd())
    try:
        install_fakes()
    except ImportError:
        emit(kind="error", step=-1, error="python-telegram-bot isn't installed in this bot's environment (add python-telegram-bot to requirements.txt)")
        emit(kind="done")
        return
    target = sys.argv[1:]
    try:
        if target[:1] == ["-m"]:
            sys.argv = [target[1], *target[2:]]
            runpy.run_module(target[1], run_name="__main__", alter_sys=True)
        else:
            sys.argv = target
            runpy.run_path(target[0], run_name="__main__")
    except SystemExit:
        pass
    except Exception as exc:  # noqa: BLE001
        emit(kind="error", step=-1, error="the program failed while starting:\n" + short_tb(exc))
    if not STATE["started"]:
        mods = sys.modules
        other = "aiogram" if "aiogram" in mods else "telebot (pyTelegramBotAPI)" if "telebot" in mods else None
        emit(kind="error", step=-1, error=f"the fake Telegram runs python-telegram-bot bots; this one uses {other}" if other
             else "the program ended without starting a python-telegram-bot bot (app.run_polling() was never called)")
    emit(kind="done")


if __name__ == "__main__":
    main()
