"""Runs a discord.py bot against a fake Discord, for Kojy's test_discord.

Run by the runner in a COPY of the project, with the bot's virtualenv and
user, and a fake DISCORD_TOKEN:
    KOJY_DISCORD_TEST='{"steps": [...]}' python discordtest.py main.py
    KOJY_DISCORD_TEST='{"steps": [...]}' python discordtest.py -m package.module

The bot's own start-up code runs as usual, but Bot.start never connects:
it runs the bot's setup_hook (cogs, extensions), then the steps, then
exits. Works for commands.Bot and for discord.Client with a CommandTree.
Each step acts the way Discord would, with fake users, a fake server and a
fake channel, and records what the bot sends and does:
    {"slash": "config set", "args": {"setting": "x"}, "user": "amy"}   a slash (or hybrid) command
    {"command": "!hello there", "user": "bob"}                          a prefix command, called directly
    {"message": "hello everyone", "user": "bob"}                        a plain message: on_message runs
                                                                        (prefix commands too, with their checks)
    {"click": "Close Ticket", "user": "amy"}                            a button or menu on the bot's last message
    {"click": "Pick a role", "value": "red"}                            ... a select menu, with the value chosen
    {"modal": {"Reason": "spam"}, "user": "amy"}                        fills in and submits the last form (modal)
    {"member_join": "carol"}                                            a member joins the server
    {"reaction": "👍", "user": "amy"}                                   a reaction on the bot's last message
With "serve": true it then reads more steps, one JSON per line, from stdin
(the browser's test room), and prints step_done after each.
Slash and !command steps call the command's callback: its permission checks
don't run. A "message" step goes through discord.py's own command handling,
checks included.

Prints one line per event:  KOJY_EVENT {json}
    ready      the bot is set up: its slash and prefix commands, cogs, cogs that failed
    sent       the bot sent, replied, edited or showed a form
    action     the bot did something else (gave a role, kicked, made a channel, ...)
    cog_failed an extension (cog) failed to load, with its error
    error      a step failed (with the bot's own traceback), or the test couldn't run
    note       worth knowing (a command never answered the interaction, a check refused)
    done       the end
"""

from __future__ import annotations

import asyncio
import datetime
import inspect
import itertools
import json
import os
import runpy
import sys
import traceback
import warnings
from unittest import mock

SPEC = json.loads(os.environ.get("KOJY_DISCORD_TEST") or "{}")
STEPS = SPEC.get("steps") or []
_started = False
CURRENT = {"step": -1}
LAST: dict = {"message": None, "view": None, "modal": None}
WORLD: dict = {}
COG_FAILURES: list = []
_ids = itertools.count(100000000000005000)


def emit(**event) -> None:
    print("KOJY_EVENT " + json.dumps(event, default=str), flush=True)


def short_tb(exc: BaseException) -> str:
    """The traceback's frames in the bot's own files, plus the error."""
    here = os.getcwd()
    frames = [f for f in traceback.extract_tb(exc.__traceback__)
              if not f.filename.startswith("<") and os.path.abspath(f.filename).startswith(here + os.sep)
              and not f.filename.endswith("discordtest.py") and "site-packages" not in f.filename]
    lines = [f'  File "{os.path.relpath(os.path.abspath(f.filename), here)}", line {f.lineno}, in {f.name}\n    {f.line}' for f in frames[-6:]]
    return "\n".join(lines + [f"{type(exc).__name__}: {exc}"])


def attr(obj, name: str):
    """getattr without discord.py's deprecation warnings (TextInput.label in 2.7) in the output."""
    # record=True: discord.py's own warning helper resets the filters, so they're caught instead of printed.
    with warnings.catch_warnings(record=True):
        return getattr(obj, name, None)


def form_fields(modal) -> list:
    """(names, input) for each text field of a form; discord.py 2.7 may wrap a field in a ui.Label."""
    fields = []
    for child in attr(modal, "children") or []:
        inner = attr(child, "component") or child
        names = [n for n in (attr(child, "text"), attr(child, "label"), attr(inner, "label"), attr(inner, "custom_id")) if n]
        if names:
            fields.append(([str(n) for n in names], inner))
    return fields


def label(value) -> str:
    """A short name for an argument the bot passed (a role, a member, a number)."""
    if isinstance(value, (str, int, float, bool)) or value is None:
        return str(value)
    name = getattr(value, "name", None)
    return name if isinstance(name, str) else type(value).__name__


def describe_send(args, kwargs) -> dict:
    out = {}
    content = kwargs.get("content", args[0] if args else None)
    if content is not None:
        out["content"] = str(content)
    embeds = list(kwargs.get("embeds") or []) + ([kwargs["embed"]] if kwargs.get("embed") is not None else [])
    if embeds:
        rendered = []
        for e in embeds:
            try:
                d = e.to_dict()
            except Exception:
                d = {"description": str(e)}
            fields = " | ".join(f"{f.get('name')}: {f.get('value')}" for f in d.get("fields", []))
            rendered.append(" — ".join(x for x in (d.get("title"), d.get("description"), fields) if x))
        out["embeds"] = rendered
    if kwargs.get("ephemeral"):
        out["ephemeral"] = True
    view = kwargs.get("view")
    if view is not None:
        out["view"] = type(view).__name__
        out["buttons"] = item_labels(view)
        menus = select_menus(view)
        if menus:
            out["menus"] = menus
    if kwargs.get("file") is not None or kwargs.get("files"):
        out["file"] = True
    return out


def item_labels(view) -> list:
    labels = []
    for item in attr(view, "children") or []:
        text = attr(item, "label") or attr(item, "placeholder") or str(attr(item, "emoji") or "") or attr(item, "custom_id")
        if text:
            labels.append(str(text))
    return labels


def select_menus(view) -> list:
    """The view's select menus with their choices (for the browser's test room)."""
    menus = []
    for item in attr(view, "children") or []:
        options = attr(item, "options")
        if options is None:
            continue
        name = str(attr(item, "placeholder") or attr(item, "custom_id") or "menu")
        menus.append({"name": name, "options": [{"label": str(attr(o, "label")), "value": str(attr(o, "value"))} for o in options or []][:25]})
    return menus


def recorder(step: int, where: str):
    async def send(*args, **kwargs):
        emit(step=step, kind="sent", where=where, **describe_send(args, kwargs))
        msg = mock.MagicMock(name="SentMessage")
        msg.id = next(_ids)
        msg.content = str(kwargs.get("content", args[0] if args else "") or "")
        msg.edit = mock.AsyncMock(side_effect=recorder(step, "edit"))
        msg.reply = mock.AsyncMock(side_effect=recorder(step, "reply"))
        msg.add_reaction = mock.AsyncMock(side_effect=action(step, "add_reaction"))
        msg.delete = mock.AsyncMock(side_effect=action(step, "delete_message"))
        msg.pin = mock.AsyncMock(side_effect=action(step, "pin"))
        msg.create_thread = mock.AsyncMock(side_effect=action(step, "create_thread"))
        LAST["message"] = msg
        if kwargs.get("view") is not None:
            LAST["view"] = kwargs["view"]
        return msg
    return send


def action(step: int, what: str, returns=None):
    """An awaitable method of a fake object that records what the bot did."""
    async def act(*args, **kwargs):
        parts = [label(a) for a in args] + [f"{k}={label(v)}" for k, v in kwargs.items() if k != "reason"]
        emit(step=step, kind="action", content=f"{what}({', '.join(parts)})")
        return returns() if callable(returns) else mock.MagicMock(name=what)
    return act


class _NoTyping:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    def __await__(self):
        return asyncio.sleep(0).__await__()


def permissions(admin: bool):
    import discord

    return discord.Permissions.all() if admin else discord.Permissions(send_messages=True, read_messages=True, read_message_history=True, add_reactions=True, use_application_commands=True)


def fake_user(name: str, uid: int, step: int | None = None, admin: bool = True):
    step = CURRENT["step"] if step is None else step
    u = mock.MagicMock(name=f"Member {name}")
    u.name = u.display_name = u.global_name = name
    u.id = uid
    u.mention = f"<@{uid}>"
    u.bot = False
    u.__str__.return_value = name
    u.roles = []
    u.guild_permissions = permissions(admin)
    u.joined_at = u.created_at = datetime.datetime.now(datetime.timezone.utc)
    u.display_avatar.url = u.avatar.url = "https://cdn.discordapp.com/embed/avatars/0.png"
    u.send = mock.AsyncMock(side_effect=recorder(step, "dm"))
    for what in ("add_roles", "remove_roles", "kick", "ban", "unban", "timeout", "edit", "move_to"):
        setattr(u, what, mock.AsyncMock(side_effect=action(step, f"{what} {name}")))
    u.create_dm = mock.AsyncMock(return_value=u)
    return u


def fake_channel(step: int, name: str, cid: int):
    c = mock.MagicMock(name=f"Channel {name}")
    c.name = name
    c.id = cid
    c.mention = f"<#{cid}>"
    c.__str__.return_value = name
    c.send = mock.AsyncMock(side_effect=recorder(step, "channel" if name == "general" else f"#{name}"))
    for what in ("purge", "delete", "set_permissions", "edit", "create_thread", "create_webhook"):
        setattr(c, what, mock.AsyncMock(side_effect=action(step, f"{what} #{name}")))
    c.fetch_message = mock.AsyncMock(side_effect=lambda *_a, **_k: LAST["message"] or mock.MagicMock(name="Message"))
    c.typing = lambda *_a, **_k: _NoTyping()
    c.permissions_for = lambda member: getattr(member, "guild_permissions", permissions(True))
    return c


def fake_world(step: int, user_name: str, admin: bool = True):
    guild = mock.MagicMock(name="Guild")
    guild.name = "Test Server"
    guild.id = 100000000000000001
    guild.member_count = 42
    guild.owner_id = 100000000000000099
    guild.__str__.return_value = "Test Server"
    channel = fake_channel(step, "general", 100000000000000002)
    user = fake_user(user_name, 100000000000000100 + max(step, 0), step, admin)
    user.guild = guild
    guild.system_channel = channel
    guild.text_channels = guild.channels = [channel]
    guild.members = [user]
    guild.roles = []
    guild.me = fake_user("TestBot", 1, step)
    guild.get_channel = lambda cid: channel if cid == channel.id else fake_channel(step, f"channel-{cid}", cid)
    guild.get_member = lambda uid: user if uid == user.id else fake_user(f"user-{uid}", uid, step, False)
    guild.fetch_member = mock.AsyncMock(side_effect=lambda uid: guild.get_member(uid))

    def role(rid):
        r = mock.MagicMock(name=f"Role {rid}")
        r.id = rid
        r.name = r.mention = f"role-{rid}"
        r.__str__.return_value = r.name
        return r
    guild.get_role = role
    for what in ("create_text_channel", "create_category", "create_voice_channel"):
        setattr(guild, what, mock.AsyncMock(side_effect=action(step, what, returns=lambda: fake_channel(step, "new-channel", next(_ids)))))
    for what in ("create_role", "ban", "unban", "kick"):
        setattr(guild, what, mock.AsyncMock(side_effect=action(step, what)))
    WORLD.update(guild=guild, channel=channel, user=user)
    return guild, channel, user


def convert(value, annotation):
    """A step's argument as the command's parameter wants it."""
    try:
        name = getattr(annotation, "__name__", str(annotation))
        if annotation is int or name == "int":
            return int(value)
        if annotation is float or name == "float":
            return float(value)
        if annotation is bool or name == "bool":
            return str(value).lower() in ("1", "true", "yes", "on")
        if "Member" in str(annotation) or "User" in str(annotation):
            return fake_user(str(value).lstrip("@"), 100000000000000900)
        if "Role" in str(annotation) or "Channel" in str(annotation):
            m = fake_channel(CURRENT["step"], str(value).lstrip("#"), 100000000000000800) if "Channel" in str(annotation) else mock.MagicMock(name=str(value))
            m.name = str(value)
            m.mention = f"#{value}"
            m.__str__.return_value = str(value)
            return m
    except (TypeError, ValueError):
        pass
    return value


def find_tree(bot):
    """The bot's CommandTree: bot.tree on commands.Bot, the one made for a discord.Client otherwise."""
    tree = getattr(bot, "tree", None)
    if tree is None:
        tree = getattr(getattr(bot, "_connection", None), "_command_tree", None)
    return tree


def slash_names(bot) -> list:
    tree = find_tree(bot)
    return sorted(c.qualified_name for c in tree.walk_commands()) if tree is not None else []


def find_slash(bot, path: str):
    import discord

    parts = path.strip().lstrip("/").split()
    tree = find_tree(bot)
    if not parts or tree is None:
        return None
    roots = list(tree.get_commands())
    for guild_cmds in getattr(tree, "_guild_commands", {}).values():
        roots.extend(guild_cmds.values())
    found = next((c for c in roots if c.name == parts[0]), None)
    for part in parts[1:]:
        if found is None or not isinstance(found, discord.app_commands.Group):
            return None
        found = next((c for c in found.commands if c.name == part), None)
    return found


def make_interaction(bot, step: int, guild, channel, user):
    """A fake Interaction; done["v"] says whether the bot answered it."""
    interaction = mock.MagicMock(name="Interaction")
    interaction.user = user
    interaction.guild = guild
    interaction.guild_id = guild.id
    interaction.channel = channel
    interaction.channel_id = channel.id
    interaction.client = bot
    interaction.message = LAST["message"]
    done = {"v": False}

    def answered(where):
        inner = recorder(step, where)

        async def send(*a, **k):
            done["v"] = True
            return await inner(*a, **k)
        return send

    async def send_modal(modal):
        done["v"] = True
        LAST["modal"] = modal
        fields = [names[0] for names, _inner in form_fields(modal)]
        emit(step=step, kind="sent", where="modal", fields=fields, content=f"{getattr(modal, 'title', '') or type(modal).__name__} (fields: {', '.join(fields) or 'none'})")

    async def defer(*_a, **_k):
        done["v"] = True

    interaction.response.send_message = mock.AsyncMock(side_effect=answered("reply"))
    interaction.response.defer = mock.AsyncMock(side_effect=defer)
    interaction.response.edit_message = mock.AsyncMock(side_effect=answered("edit"))
    interaction.response.send_modal = mock.AsyncMock(side_effect=send_modal)
    interaction.response.is_done = lambda: done["v"]
    interaction.followup.send = mock.AsyncMock(side_effect=recorder(step, "followup"))
    interaction.edit_original_response = mock.AsyncMock(side_effect=recorder(step, "edit"))
    interaction.original_response = mock.AsyncMock(side_effect=lambda: LAST["message"])
    interaction.delete_original_response = mock.AsyncMock(side_effect=action(step, "delete_original_response"))
    return interaction, done, answered


def make_ctx(bot, step: int, guild, channel, user, text: str = "", prefix: str = "!", interaction=None, answered=None):
    """A fake commands.Context; on a hybrid command's slash path, its sends answer the interaction."""
    ctx = mock.MagicMock(name="Context")
    ctx.author = user
    ctx.guild = guild
    ctx.channel = channel
    ctx.bot = bot
    ctx.prefix = prefix
    ctx.interaction = interaction
    ctx.message.content = text
    ctx.message.author = user
    ctx.message.id = next(_ids)
    ctx.message.add_reaction = mock.AsyncMock(side_effect=action(step, "add_reaction"))
    ctx.message.delete = mock.AsyncMock(side_effect=action(step, "delete_message"))
    ctx.me = guild.me
    if interaction is not None and answered is not None:
        ctx.send = mock.AsyncMock(side_effect=answered("reply"))
        ctx.reply = mock.AsyncMock(side_effect=answered("reply"))
    else:
        ctx.send = mock.AsyncMock(side_effect=recorder(step, "channel"))
        ctx.reply = mock.AsyncMock(side_effect=recorder(step, "reply"))
    ctx.defer = mock.AsyncMock(side_effect=(interaction.response.defer if interaction is not None else None))
    ctx.typing = lambda *_a, **_k: _NoTyping()
    return ctx


async def run_slash(bot, step: int, s: dict) -> None:
    import discord

    cmd = find_slash(bot, s["slash"])
    if cmd is None or isinstance(cmd, discord.app_commands.Group):
        emit(step=step, kind="error", error=f'no slash command "/{s["slash"]}"', known=slash_names(bot))
        return
    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    interaction, done, answered = make_interaction(bot, step, guild, channel, user)
    params = {p.name: p for p in cmd.parameters}
    args = {k: convert(v, _annotation(cmd, k)) for k, v in (s.get("args") or {}).items() if k in params}
    unknown = [k for k in (s.get("args") or {}) if k not in params]
    if unknown:
        emit(step=step, kind="error", error=f"/{cmd.qualified_name} has no option {', '.join(unknown)}; its options: {', '.join(params) or 'none'}")
        return
    missing = [p.name for p in cmd.parameters if p.required and p.name not in args]
    if missing:
        emit(step=step, kind="error", error=f"/{cmd.qualified_name} needs {', '.join(missing)}")
        return
    binding = getattr(cmd, "binding", None)
    if is_hybrid(cmd):
        # A hybrid command's callback takes a Context, not the Interaction.
        target = make_ctx(bot, step, guild, channel, user, text=f"/{cmd.qualified_name}", prefix="/", interaction=interaction, answered=answered)
    else:
        target = interaction
    call = cmd.callback(binding, target, **args) if binding is not None else cmd.callback(target, **args)
    await asyncio.wait_for(call, 15)
    if not done["v"] and not interaction.followup.send.called:
        emit(step=step, kind="note", note="the command never answered the interaction (Discord shows 'The application did not respond')")


def is_hybrid(cmd) -> bool:
    try:
        from discord.ext.commands.hybrid import HybridAppCommand
    except ImportError:
        return False
    return isinstance(cmd, HybridAppCommand)


_OPTION_TYPES = {"integer": int, "number": float, "boolean": bool}


def _annotation(cmd, name: str):
    """The parameter's type; for Range[int, ...] and other transformers, the one discord.py worked out."""
    try:
        for p in getattr(cmd, "parameters", None) or []:
            if p.name == name and getattr(p.type, "name", None) in _OPTION_TYPES:
                return _OPTION_TYPES[p.type.name]
    except Exception:
        pass
    try:
        return inspect.signature(cmd.callback).parameters[name].annotation
    except (KeyError, ValueError, TypeError):
        return None


def prefix_of(bot) -> str:
    return bot.command_prefix if isinstance(getattr(bot, "command_prefix", None), str) else ""


async def run_prefix(bot, step: int, s: dict) -> None:
    text = s["command"].strip()
    if not hasattr(bot, "get_command"):
        emit(step=step, kind="error", error="this bot is a discord.Client: it has no prefix commands (use a message step for on_message)")
        return
    prefix = prefix_of(bot)
    body = text[len(prefix):] if prefix and text.startswith(prefix) else text.lstrip("!?.$-/")
    words = body.split()
    cmd = bot.get_command(" ".join(words)) if words else None
    for i in range(len(words), 0, -1):
        if cmd is not None:
            break
        cmd = bot.get_command(" ".join(words[:i]))
    # get_command("hello big world") returns hello itself: the command's own name says how many words it took.
    used = len(cmd.qualified_name.split()) if cmd is not None else 0
    if cmd is None:
        emit(step=step, kind="error", error=f'no prefix command "{text}"', known=sorted(c.qualified_name for c in bot.walk_commands()))
        return
    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    ctx = make_ctx(bot, step, guild, channel, user, text=text, prefix=prefix or "!")
    params = list(cmd.clean_params.values())
    rest = words[used:]
    args = []
    args_kw = {}
    for i, p in enumerate(params):
        if p.kind == inspect.Parameter.KEYWORD_ONLY:  # "*, text": the rest of the line
            args_kw = {p.name: " ".join(rest[i:])}
            break
        if i < len(rest):
            args.append(convert(rest[i], p.annotation))
    call = cmd.callback(cmd.cog, ctx, *args, **args_kw) if cmd.cog is not None else cmd.callback(ctx, *args, **args_kw)
    await asyncio.wait_for(call, 15)


def fake_message(step: int, text: str, user, channel, guild):
    import discord

    msg = mock.MagicMock(name="Message")
    msg.id = next(_ids)
    msg.content = msg.clean_content = text
    msg.author = user
    msg.channel = channel
    msg.guild = guild
    msg.mentions = []
    msg.role_mentions = []
    msg.channel_mentions = []
    msg.attachments = []
    msg.embeds = []
    msg.stickers = []
    msg.reference = None
    msg.webhook_id = None
    msg.type = discord.MessageType.default
    msg.created_at = datetime.datetime.now(datetime.timezone.utc)
    msg.edited_at = None
    msg.reply = mock.AsyncMock(side_effect=recorder(step, "reply"))
    msg.add_reaction = mock.AsyncMock(side_effect=action(step, "add_reaction"))
    msg.delete = mock.AsyncMock(side_effect=action(step, "delete_message"))
    return msg


async def settle(timeout: float = 15) -> bool:
    """Waits for the event handlers dispatch() started (False when they took too long)."""
    me = asyncio.current_task()
    for _ in range(20):
        await asyncio.sleep(0)
        pending = [t for t in asyncio.all_tasks() if t is not me and not t.done() and (t.get_name() or "").startswith("discord.py")]
        if not pending:
            return True
        _done, still = await asyncio.wait(pending, timeout=timeout)
        if still:
            return False
    return True


async def run_message(bot, step: int, s: dict) -> None:
    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    msg = fake_message(step, str(s["message"]), user, channel, guild)
    bot.dispatch("message", msg)
    if not await settle():
        emit(step=step, kind="error", error="the bot's on_message didn't finish within 15s")


async def run_member_join(bot, step: int, s: dict) -> None:
    guild, _channel, _user = fake_world(step, "tester")
    member = fake_user(str(s["member_join"]), next(_ids), step, admin=False)
    member.guild = guild
    bot.dispatch("member_join", member)
    if not await settle():
        emit(step=step, kind="error", error="on_member_join didn't finish within 15s")


async def run_reaction(bot, step: int, s: dict) -> None:
    import discord

    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    message = LAST["message"]
    emoji = str(s["reaction"])
    payload = mock.MagicMock(name="RawReactionActionEvent")
    payload.emoji = discord.PartialEmoji(name=emoji)
    payload.user_id = user.id
    payload.member = user
    payload.message_id = int(s.get("message_id") or (message.id if message is not None else 0))
    payload.channel_id = channel.id
    payload.guild_id = guild.id
    payload.event_type = "REACTION_ADD"
    bot.dispatch("raw_reaction_add", payload)
    if message is not None:
        reaction = mock.MagicMock(name="Reaction")
        reaction.emoji = emoji
        reaction.message = message
        reaction.count = 2
        bot.dispatch("reaction_add", reaction, user)
    if not await settle():
        emit(step=step, kind="error", error="the reaction handlers didn't finish within 15s")


def find_item(view, wanted: str):
    """(item, values) for a button by label/emoji/id, or a select by placeholder/id or one of its options."""
    import discord

    want = wanted.strip().lower()
    for item in attr(view, "children") or []:
        names = [attr(item, "label"), attr(item, "placeholder"), attr(item, "custom_id"), str(attr(item, "emoji") or "")]
        if any(n and str(n).strip().lower() == want for n in names):
            return item, None
        if isinstance(item, discord.ui.Select):
            for opt in getattr(item, "options", []):
                if want in (str(opt.label).lower(), str(opt.value).lower()):
                    return item, [opt.value]
    return None, None


async def run_click(bot, step: int, s: dict) -> None:
    import discord

    view = LAST["view"]
    if view is None:
        emit(step=step, kind="error", error="the bot hasn't sent any buttons or menus yet: run the command that shows them first")
        return
    item, values = find_item(view, str(s["click"]))
    if item is None:
        emit(step=step, kind="error", error=f'no button or menu "{s["click"]}" on the bot\'s last message', known=item_labels(view))
        return
    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    interaction, done, _answered = make_interaction(bot, step, guild, channel, user)
    if isinstance(item, discord.ui.Select):
        chosen = values or ([s["value"]] if s.get("value") is not None else [o.value for o in item.options[:1]])
        item._values = chosen
        interaction.data = {"custom_id": item.custom_id, "values": chosen}
    else:
        interaction.data = {"custom_id": getattr(item, "custom_id", None)}
    if not await view.interaction_check(interaction):
        emit(step=step, kind="note", note="the view's interaction_check refused this user")
        return
    await asyncio.wait_for(item.callback(interaction), 15)
    if not done["v"] and not interaction.followup.send.called:
        emit(step=step, kind="note", note="the button never answered the interaction (Discord shows 'This interaction failed')")


async def run_modal(bot, step: int, s: dict) -> None:
    modal = LAST["modal"]
    if modal is None:
        emit(step=step, kind="error", error="the bot hasn't shown a form (modal) yet: run the command or click the button that opens it first")
        return
    answers = {str(k).strip().lower(): str(v) for k, v in (s.get("modal") or {}).items()}
    for names, field in form_fields(modal):
        for key in names:
            if key.strip().lower() in answers:
                field._value = answers[key.strip().lower()]
                break
    guild, channel, user = fake_world(step, s.get("user") or "tester", s.get("admin", True) is not False)
    interaction, done, _answered = make_interaction(bot, step, guild, channel, user)
    if not await modal.interaction_check(interaction):
        emit(step=step, kind="note", note="the form's interaction_check refused this user")
        return
    await asyncio.wait_for(modal.on_submit(interaction), 15)
    if not done["v"] and not interaction.followup.send.called:
        emit(step=step, kind="note", note="the form never answered the interaction (Discord shows 'Something went wrong')")


RUNNERS = (
    ("slash", run_slash), ("command", run_prefix), ("message", run_message), ("click", run_click),
    ("modal", run_modal), ("member_join", run_member_join), ("reaction", run_reaction),
)


async def run_steps(bot) -> None:
    prefix = sorted(c.qualified_name for c in bot.walk_commands()) if hasattr(bot, "walk_commands") else []
    cogs = sorted(getattr(bot, "cogs", {}) or {})
    emit(kind="ready", slash=slash_names(bot), prefix=prefix, cogs=cogs, failed_cogs=[f["name"] for f in COG_FAILURES])
    for i, s in enumerate(STEPS):
        await run_one(bot, i, s)
    if SPEC.get("serve"):
        # The browser's test room: one step per line on stdin, until stdin closes.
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
            await run_one(bot, i, step)
            emit(step=i, kind="step_done")
            i += 1


async def run_one(bot, i: int, s: dict) -> None:
    CURRENT["step"] = i
    runner = next((fn for key, fn in RUNNERS if s.get(key) not in (None, "", {})), None)
    try:
        if runner is None:
            emit(step=i, kind="error", error="a step needs one of: " + ", ".join(k for k, _ in RUNNERS))
        else:
            await runner(bot, i, s)
    except asyncio.TimeoutError:
        emit(step=i, kind="error", error="the step didn't finish within 15s")
    except Exception as exc:  # noqa: BLE001 — every bot error is reported, the test goes on
        emit(step=i, kind="error", error=short_tb(exc))


def prepare(bot) -> None:
    """Gives the bot what it would have once connected: its own user, channels and servers it can look up, error reports."""
    try:
        me = fake_user("TestBot", 1)
        me.bot = True
        bot._connection.user = me
    except Exception:  # noqa: BLE001 - a bot without a normal connection state: left as is
        pass
    bot.get_channel = lambda cid: (WORLD.get("channel") if WORLD.get("channel") is not None and cid == WORLD["channel"].id else fake_channel(CURRENT["step"], f"channel-{cid}", cid))
    bot.fetch_channel = mock.AsyncMock(side_effect=lambda cid: bot.get_channel(cid))
    bot.get_guild = lambda _gid: WORLD.get("guild") or fake_world(CURRENT["step"], "tester")[0]
    bot.fetch_user = mock.AsyncMock(side_effect=lambda uid: fake_user(f"user-{uid}", uid))
    bot.get_user = lambda uid: fake_user(f"user-{uid}", uid)

    async def on_error(event_method, *_args, **_kwargs):
        exc = sys.exc_info()[1]
        emit(step=CURRENT["step"], kind="error", error=f"in {event_method}:\n" + (short_tb(exc) if exc else "unknown error"))
    bot.on_error = on_error

    if hasattr(bot, "add_listener"):
        async def on_command_error(ctx, error):
            from discord.ext import commands

            original = getattr(error, "original", None)
            if original is not None:
                emit(step=CURRENT["step"], kind="error", error=short_tb(original))
            elif isinstance(error, commands.CommandNotFound):
                return
            else:
                emit(step=CURRENT["step"], kind="note", note=f"{type(error).__name__}: {error}")
        bot.add_listener(on_command_error, "on_command_error")


def install_fakes() -> None:
    import discord
    from discord import app_commands

    async def fake_start(self, token=None, *, reconnect=True):
        global _started
        _started = True
        try:
            prepare(self)
            try:
                hook = getattr(self, "_async_setup_hook", None)
                if hook is not None:
                    try:
                        await hook()
                    except Exception:  # already set up (async with bot)
                        pass
                await self.setup_hook()
            except Exception as exc:  # noqa: BLE001
                emit(kind="error", step=-1, error="setup_hook failed:\n" + short_tb(exc))
            await run_steps(self)
        except Exception as exc:  # noqa: BLE001 - the test itself failed: said, never silent
            emit(kind="error", step=-1, error="the test couldn't run the bot: " + "".join(traceback.format_exception_only(type(exc), exc)).strip())
        finally:
            emit(kind="done")
            sys.stdout.flush()
            os._exit(0)

    async def no_network(*_a, **_k):
        raise RuntimeError("the test Discord isn't connected (this call needs the real Discord)")

    discord.Client.start = fake_start
    discord.Client.login = no_network
    discord.Client.connect = no_network
    app_commands.CommandTree.sync = mock.AsyncMock(return_value=[])

    try:
        from discord.ext import commands
    except ImportError:
        return

    original_load = commands.Bot.load_extension

    async def load_extension(self, name, *, package=None):
        try:
            return await original_load(self, name, package=package)
        except Exception as exc:
            cause = getattr(exc, "original", None) or exc.__cause__ or exc
            error = short_tb(cause)
            COG_FAILURES.append({"name": name, "error": error})
            emit(kind="cog_failed", step=-1, where=name, error=error)
            raise
    commands.Bot.load_extension = load_extension

    # Sends through a real Context (on_message → process_commands) are recorded, never sent.
    async def ctx_send(self, *args, **kwargs):
        return await recorder(CURRENT["step"], "channel")(*args, **kwargs)

    async def ctx_reply(self, *args, **kwargs):
        return await recorder(CURRENT["step"], "reply")(*args, **kwargs)

    async def ctx_defer(self, *_a, **_k):
        return None
    commands.Context.send = ctx_send
    commands.Context.reply = ctx_reply
    commands.Context.defer = ctx_defer
    commands.Context.typing = lambda self, *a, **k: _NoTyping()


def main() -> None:
    sys.path.insert(0, os.getcwd())
    try:
        install_fakes()
    except ImportError:
        emit(kind="error", step=-1, error="discord.py isn't installed in this bot's environment (add discord.py to requirements.txt)")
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
    if not _started:
        emit(kind="error", step=-1, error="the program ended without starting a discord.py bot (bot.run / bot.start was never called)")
    emit(kind="done")


if __name__ == "__main__":
    main()
