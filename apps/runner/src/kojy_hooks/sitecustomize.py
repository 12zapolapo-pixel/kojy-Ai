"""
KojyAI's Discord hook (step 32). Python loads this file by itself at start
(it's on PYTHONPATH as sitecustomize) for bots started with a start command.
It does nothing until the bot imports discord.py; then it reports, as JSON
lines on fd 3 (the same channel the Highrise launcher uses):

  {"k": "command", "n": "/pay", "a": 12, "d": "ok" | "<ErrorName>"}   each command used
  {"k": "dc_guilds", "a": <servers>, "d": "<members>"}                on ready / join / leave
  {"k": "dc_sync", "a": <commands>, "d": "global" | "guild:<id>"}     each tree.sync()

and on fd 4 it takes {"op": "sync", "guild": "<id>", "req": "..."} from the
website's Discord panel: copy the commands to that server and sync them there
(they show up at once), answering {"k": "room_reply", ...}.

It never changes what the bot does: every patch calls the original and any
error of its own is swallowed.
OWNERSHIP: apps/runner
"""
import importlib.abc
import importlib.machinery
import json
import os
import sys
import threading
import time

_OUT = None
_TREES = []
_CLIENTS = []
_LOCK = threading.Lock()


def _emit(**event):
    global _OUT
    try:
        with _LOCK:
            if _OUT is None:
                _OUT = os.fdopen(3, "w", buffering=1)
            _OUT.write(json.dumps(event) + "\n")
    except Exception:
        pass


def _failure(obj):
    err = getattr(obj, "_kojy_error", None)
    if err is None:
        return "error"
    err = getattr(err, "original", None) or err
    return type(err).__name__[:40]


def _guilds(client):
    try:
        guilds = list(client.guilds)
        members = sum(int(getattr(g, "member_count", 0) or 0) for g in guilds)
        _emit(k="dc_guilds", a=len(guilds), d=str(members))
    except Exception:
        pass


def _patch_tree(mod):
    Tree = mod.CommandTree
    init, sync, call = Tree.__init__, Tree.sync, Tree._call

    def __init__(self, *a, **k):
        init(self, *a, **k)
        _TREES.append(self)

    async def sync_(self, *a, **k):
        out = await sync(self, *a, **k)
        guild = k.get("guild")
        _emit(k="dc_sync", a=len(out or []), d=f"guild:{guild.id}" if guild is not None else "global")
        return out

    async def _call(self, interaction):
        start = time.monotonic()
        try:
            return await call(self, interaction)
        finally:
            try:
                cmd = interaction.command
                name = "/" + (cmd.qualified_name if cmd is not None else str((interaction.data or {}).get("name", "?")))
                failed = getattr(interaction, "command_failed", False)
                _emit(k="command", n=name[:100], a=int((time.monotonic() - start) * 1000), d=_failure(interaction) if failed else "ok")
            except Exception:
                pass

    Tree.__init__, Tree.sync, Tree._call = __init__, sync_, _call

    Command = sys.modules["discord.app_commands.commands"].Command
    handlers = Command._invoke_error_handlers

    async def _invoke_error_handlers(self, interaction, error):
        try:
            interaction._kojy_error = error
        except Exception:
            pass
        return await handlers(self, interaction, error)

    Command._invoke_error_handlers = _invoke_error_handlers


def _patch_client(mod):
    Client = mod.Client
    dispatch = Client.dispatch

    def dispatch_(self, event, *a, **k):
        if event in ("ready", "guild_join", "guild_remove"):
            if self not in _CLIENTS:
                _CLIENTS.append(self)
            _guilds(self)
        return dispatch(self, event, *a, **k)

    Client.dispatch = dispatch_


def _patch_bot(mod):
    Bot = mod.BotBase
    invoke = Bot.invoke

    async def invoke_(self, ctx):
        start = time.monotonic()
        try:
            return await invoke(self, ctx)
        finally:
            try:
                if ctx.command is not None:
                    _emit(k="command", n=(str(ctx.prefix or "") + ctx.command.qualified_name)[:100],
                          a=int((time.monotonic() - start) * 1000), d=_failure(ctx) if ctx.command_failed else "ok")
            except Exception:
                pass

    Bot.invoke = invoke_
    Command = sys.modules["discord.ext.commands.core"].Command
    dispatch_error = Command.dispatch_error

    async def dispatch_error_(self, ctx, error):
        try:
            ctx._kojy_error = error
        except Exception:
            pass
        return await dispatch_error(self, ctx, error)

    Command.dispatch_error = dispatch_error_


_PATCHES = {"discord.app_commands.tree": _patch_tree, "discord.client": _patch_client, "discord.ext.commands.bot": _patch_bot}


class _Loader(importlib.abc.Loader):
    def __init__(self, inner, patch):
        self.inner, self.patch = inner, patch

    def create_module(self, spec):
        return self.inner.create_module(spec)

    def exec_module(self, module):
        self.inner.exec_module(module)
        try:
            self.patch(module)
        except Exception:
            pass


class _Finder(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        patch = _PATCHES.get(name)
        if patch is None:
            return None
        spec = importlib.machinery.PathFinder.find_spec(name, path)
        if spec is None or spec.loader is None:
            return None
        spec.loader = _Loader(spec.loader, patch)
        return spec


def _reply(req, ok, msg):
    _emit(k="room_reply", req=req, ok=ok, msg=msg)


def _sync(cmd):
    req = cmd.get("req")
    tree = _TREES[-1] if _TREES else None
    if tree is None or getattr(tree.client, "user", None) is None:
        return _reply(req, False, "The bot isn't connected to Discord yet.")
    import asyncio
    import discord

    async def go():
        guild = discord.Object(id=int(cmd["guild"]))
        tree.copy_global_to(guild=guild)
        return await tree.sync(guild=guild)

    try:
        done = asyncio.run_coroutine_threadsafe(go(), tree.client.loop).result(timeout=10)
        _reply(req, True, f"{len(done)} commands updated on your test server.")
    except Exception as e:
        _reply(req, False, f"Discord said no: {type(e).__name__}: {str(e)[:160]}")


def _commands():
    try:
        for line in os.fdopen(4, "r"):
            try:
                cmd = json.loads(line)
            except ValueError:
                continue
            if cmd.get("op") == "sync" and str(cmd.get("guild", "")).isdigit():
                _sync(cmd)
            elif cmd.get("op") == "look":
                for c in _CLIENTS[-1:]:
                    _guilds(c)
                _reply(cmd.get("req"), True, "")
            else:
                _reply(cmd.get("req"), False, "Unknown command.")
    except Exception:
        pass


if os.environ.get("KOJY_DISCORD_HOOK") == "1":
    sys.meta_path.insert(0, _Finder())
    if os.environ.get("KOJY_ROOM_FD") == "4":
        threading.Thread(target=_commands, name="kojy-discord", daemon=True).start()
