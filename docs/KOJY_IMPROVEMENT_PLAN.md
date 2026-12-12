# KojyAI improvement plan: from "Kojy wrote it" to "Kojy proved it works"

Written after testing KojyAI three ways (December 2026):

- **as a user**: sign-up, the New bot page, the bot page, every panel, on desktop and phone;
- **as a developer**: typecheck, lint, 728 unit tests, build, 26 integration tests, then about
  65 of Kojy's tools driven one by one through a scripted AI, plus attacks on paths, ZIPs, SQL,
  the network and prompt injection;
- **on a real bot Kojy built**: the Crii Discord bot (15 cogs).

## What the testing showed

Kojy's tools are strong, and its safety rules held against every attack. The bugs that hurt
are in three places:

1. **Environments that break code silently.** Every bot gets `highrise-bot-sdk`, which pins
   `typing_extensions<4`. That breaks newer libraries in Discord bots: Crii's whole music cog
   never loads, and nothing says so.
2. **Checks that say "fine" when the bot isn't.** `check_code` said *"no sure bugs"* about Crii.
   `type_check` had found `/coinflip` calling `db.get_wallet`, which doesn't exist, but only
   inside a list of 121 type warnings. The fake Discord can't run hybrid commands, never
   mentions a cog that didn't load, and doesn't notice that `message_content` is off.
3. **The owner can't see what works.** Nothing on the bot page says which commands work, which
   were tested, or which features are only half-built.

So the plan's headline is **proof**. Kojy finishes every build with a report card that lists
every command and whether it passed, and the owner can try the bot in a test room in the
browser. Phase 1 fixes every bug found, so the report card has honest checks to stand on.

Acceptance bots for every phase, as Japalo was for hosting:

- **Crii** (Discord): a fresh upload must show the music cog loading and flag `/coinflip`,
  the missing `message_content`, the ticket privacy leak and the shared button IDs.
- **The owner's Highrise bot**: must stay exactly as it runs today. Nothing in this plan may
  change how a working bot runs.

| Phase | What the owner sees | Size |
|---|---|---|
| 1 | Every bug found is fixed; libraries like wavelink just work; Kojy's checks tell the truth | M |
| 2 | **Report card**: every command ✅/❌, cogs loaded, packages, secrets, intents; a "Fix with Kojy" button | L |
| 3 | **Test room in the browser**: chat with your bot as fake users, click its Discord buttons, save a session as a test | L |
| 4 | Kojy builds better: checklists per bot kind, locked dependencies, no half-built features | M |
| 5 | Website polish: a real idea box, smoother sign-up, ZIP on the New bot page, a Radio panel | M |

Order: 1 → 2 → 3, then 4 and 5 in any order. Phase 2 needs Phase 1's honest checks, and
Phase 3 reuses Phase 2's command discovery.

---

## Phase 1: Fix everything that was found

Each item comes with where it lives, the fix, and the test that proves it.

### 1.1 Base packages per kind of bot (the music-cog bug)
- **Where:** `apps/runner/src/supervisor.ts:110` (`BASE_REQUIREMENTS`), the install at about line 1051.
- **Fix:** install `highrise-bot-sdk` only for Highrise bots (entrypoint `module:Class`). A
  `run:` bot gets only `setuptools<82` and its own `requirements.txt`. The venv hash already
  includes the base list, so existing Discord bots rebuild a clean venv on their next start,
  and Highrise bots are untouched.
- **Then, after every install:** run `pip check`, and try importing each top-level package the
  code imports (`codecheck.py` already finds them). A conflict or an import that fails becomes
  a clear console line: *"wavelink can't load: it needs typing_extensions ≥ 4.5, but 3.10 is
  installed because …"*. It also becomes an incident Kojy can fix.
- **Test:** a unit test that a `run:` bot's install list doesn't contain the Highrise SDK. Done
  when Crii's `import wavelink` works and `/play` shows up in the command list.

### 1.2 `check_code` tells the truth
- **Where:** `apps/runner/src/codecheck.py`, the `check_code` case in `agent/tools.ts`.
- **Fix:** add a short **sure bugs** section, taken from mypy but limited to errors that are
  never false alarms:
  - `attr-defined` on the project's own modules (`core.db has no get_wallet`);
  - `name-defined`;
  - `call-arg` (wrong number of arguments) on the project's own functions;
  - imports of the project's own modules that don't resolve.
- **Also:** load every Discord extension or cog for real in the fake run and list the ones that
  fail, with their error. The 79 "may be None" warnings stay in `type_check`, not here.
- **Test:** on Crii, `check_code` must report the 6 `get_wallet`/`update_wallet` calls and
  nothing about `random`. A clean starter bot must still say "no sure bugs".

### 1.3 The fake Discord covers real bots
- **Where:** `apps/runner/src/discordtest.py`.
- **Fixes:**
  - **Hybrid commands:** give `ctx.send` and `ctx.reply` async fakes on the app-command path
    too, and fill in `ctx.author.id` with a real number. Today 10 of Crii's commands fail
    inside the test, not inside the bot.
  - **Cogs that fail to load:** wrap `load_extension` and record each failure, so a cog that
    was skipped becomes an error in the report, not silence.
  - **`discord.Client` with `app_commands.CommandTree`:** find the tree on the client.
    Today a Client bot ends with no events at all, because `run_steps` reads `bot.tree` and
    the error is swallowed by `os._exit`. Always send an error event before exiting.
  - **New step types:** `click` (a button or select on the bot's last message, by label),
    `message` (fires `on_message`), `member_join` (fires `on_member_join`).
- **Test:** Crii's `/balance`, `/daily` and `/leaderboard` run, and a Client-based bot runs.

### 1.4 Discord code checks (new, cheap, high value)
- **Where:** `apps/runner/src/agent/discord.ts`, plus a small AST pass in `codeintel.py`.
- **Checks:**
  - The code reads `message.content`, uses `on_message` commands or a `command_prefix`, but
    never sets `intents.message_content = True`. In Crii this means leveling never gives XP
    and `!` commands are dead.
  - One `custom_id` used by many instances of a persistent view (`suggest_up`): after a
    restart, every click goes to the last one registered.
  - A persistent view class that is never re-registered in `setup_hook` or `cog_load`
    (Crii's "Close Ticket" button dies after a restart).
  - Commands that change or read moderation data with no permission check (`/warnings`).
  - A role saved for one purpose and reused for access (`auto_role` used as ticket staff).
    This one is a warning that Kojy explains, not an automatic fix.
- **Output:** these appear in `check_code` and on the report card (Phase 2), each with the
  exact fix.

### 1.5 Shell commands Kojy runs
- **Where:** the `run_command` case in `agent/tools.ts`.
- **Fix:** when a command has `pip install …>=…` or `>` inside a package spec without quotes,
  quote it or refuse with the quoted version. That is how Crii got a file named `4.5.0`.
  Run pip with `HOME` set to the venv, not the bot's folder, so `.rustup` and other caches
  stop appearing in bots.

### 1.6 One sandbox rule
- **Where:** `apps/runner/src/sandbox.ts`, `terminal.ts`, and `run_command`/`run_python` in `tools.ts`.
- **Today:** with no sandbox, the Shell refuses but Kojy's `run_command` runs as the server's
  own user.
- **Fix:** both follow the same rule. Without a sandbox, both are refused unless the owner sets
  `RUNNER_SANDBOX=off` on purpose, and then the Status page shows a red line saying bots can
  read server secrets. The Docker image ships the helper, so normal servers notice nothing.

### 1.7 Nobody can lock the owner out
- **Where:** `apps/api/src/modules/auth/router.ts`, around lines 300 and 490.
- **Fix:** count failures per account **and IP**, not per account alone. Password reset gets
  its own limit on wrong codes and is no longer blocked by the sign-in lock, so the owner can
  always recover. Unknown emails get the same "locked" answer after the same number of tries,
  so the message no longer reveals which emails have accounts.
- **Test:** add to `tests/security/rate-limiter-lockout.test.ts`, which is skipped today. Turn
  it on in CI.

### 1.8 Starter bots
- **Where:** `packages/shared/templates/_common.py`, then regenerate the 9 templates.
- **Fix:** `chunks()` also splits a single long line, at a space when it can, so no piece is
  ever longer than `size`.
- **Test:** a Python test for a 600-character line, a long list of words, and text with
  newlines.

### 1.9 Smaller bugs
| Bug | Where | Fix |
|---|---|---|
| `lint_code` and `code_metrics` say "no problems" about a file that doesn't parse | `opsTools.ts` (lint) / `perfTools.ts` (metrics) | Say "bot.py doesn't parse (line N)" first |
| `get_logs` says "back in the room after 5s" for runs that never got in | `botHealth.ts` | Say "back in the room" only after presence reports in-room |
| `set_entrypoint` accepts `bot:NoSuchClass` | `tools.ts` | Import and check the class (as `check_code` does) before saving |
| Status message shows `highrise.game:N` | where the status message is built (`supervisor.ts`, `incidents.ts`) | Only replace numbers in signatures, never in the message shown |
| `update_todo` answers "Give the steps." to a wrong argument | `tools.ts` | Name the expected shape: `items: [{step, done}]` |
| "Undo" reports 2 files when 1 changed | `undo_changes` in `tools.ts` | Count only files whose content differs |
| Data export and admin stats ignore Python bots | `gdpr/service.ts`, `admin/router.ts` | Include `bot_projects`, chats, file list, secret names (never values) |
| "New chat" doesn't clear the bot chat | `ChatTab.tsx` | Start a new thread and refresh the list |
| `detectEntrypoint` finds nothing for Discord/Telegram bots | `packages/shared/src/projects/files.ts` | Suggest `run: python main.py` when a file calls `.run(`/`run_polling(` under `__main__` |
| Request size grew to about 7,500 tokens (the doc says about 5,800) | `toolsets.ts`, `prompt.ts` | Add a test that fails above 6,500 for a template bot's "hi". Smaller requests are faster and cheaper on every provider |

**Phase 1 is done when** every row above has a test, CI is green, and a fresh upload of Crii
shows `/play` in the command list.

---

## Phase 2: The report card (the headline)

**What the owner sees:** a **Checks** tab on every bot, and a card in the chat after every Kojy
build, upload or import:

```
Crii — checked 2 minutes ago                          [Test all] [Fix with Kojy]
Packages     ✅ 4 installed, no conflicts
Cogs         ✅ 15 of 15 loaded
Secrets      ✅ DISCORD_TOKEN works · ⚠ GUILD_ID not set (commands sync slowly)
Intents      ❌ message_content off, but levels.py and ! commands need it
Commands     44 ✅   2 ❌   3 not testable here
  ❌ /coinflip   core.db has no get_wallet (games.py:20)
  ❌ /dice       same
  ⚠ /warnings   anyone can read anyone's warnings
Unfinished   tables never used: reminders, shop_items, inventories, automod_settings
```

**How it works:**
- **Find the commands automatically.**
  - Discord: the fake run already lists `tree.walk_commands()` and prefix commands.
  - Highrise: `codeintel.py` reads `on_chat`/`on_whisper` for comparisons like
    `cmd == "!x"`, `text.startswith("!x")` and dict dispatch.
- **One smoke test per command,** made automatically: Discord slash commands with sample
  arguments built from their types, Highrise commands as a chat line. A command is ✅ when it
  answers without an error. The owner can turn a smoke test into a saved test with expected
  text.
- **A new `report` runner action** collects the check results (Phase 1.1–1.4), smoke-test
  results, secrets status (`test_secrets`), presence and incidents. It's stored per bot.
- **Kojy's rule:** a build request ends with the report card. Kojy says "done" only when it is
  green, or it explains each red line and asks.
- **Files:** a new `apps/runner/src/agent/report.ts`, the API `projects.report` /
  `projects.runReport`, and a new web `ChecksTab.tsx` plus a chat card.

**Done when:** an untouched Crii upload shows exactly the reds listed above, and the owner's
Highrise bot shows all green with its real command list.

---

## Phase 3: The test room in the browser

**What the owner sees:** a **Test room** tab. You chat with your bot as yourself or as fake
users, and nothing touches the real room or the real Discord server.

- **Highrise:**
  - a chat box, a user switcher (amy, bob, a moderator), and buttons for Join, Leave,
    Tip 10g and Emote;
  - the bot's answers appear as chat, whispers, emotes and moves;
  - an error appears inline with an "Ask Kojy" button.
- **Discord:**
  - a slash-command picker built from the discovered commands, with a form for their options;
  - embeds drawn as cards, and the bot's buttons and selects clickable (Phase 1.3 `click`).
- **"Save as test"** turns the session into a saved test, so Kojy's `run_saved_tests` keeps it
  working.
- **How:** run `mockRoom.ts` and `discordtest.py` in an interactive mode (the process stays
  up and takes events over stdin) behind a WebSocket like the Shell's. Each session uses a
  temporary copy of the bot, as Kojy's tests already do, and is stopped after 10 minutes idle.

**Done when** the owner can run `!daily` and `!balance` on the Economy starter bot, and
`/poll create` then click a vote in Crii, all from the browser.

---

## Phase 4: Kojy builds better

1. **A checklist per kind of bot**, used when Kojy writes code and in its final self-review
   (`prompt.ts`, `REVIEW_NOTE` in `agent.ts`):
   - **Discord:** intents match what the code reads; mod commands have permission checks;
     persistent views have unique IDs and are re-registered; errors are shown privately;
     `GUILD_ID` sync.
   - **Highrise:** whispers handled as well as chat; messages split under the length limit;
     cooldowns; moderator-rights fallbacks; the emote IDs come from `find_emotes`.
2. **Cross-file check after every edit:** if Kojy calls a function from another file of the
   bot, it must exist (the `check_code` sure bugs from 1.2 run as part of the edit check, not
   only when asked).
3. **No half-built features:** the report card lists tables never queried, settings never
   read, and commands mentioned in help text that don't exist. Kojy either finishes them or
   says they're planned.
4. **Locked dependencies:** once a bot has run 10 minutes without a crash, save `pip freeze`
   as `requirements.lock`. Restarts install from the lock, so "it worked yesterday" stays true
   when a library releases a breaking version. `add_package` updates the lock, and the Code
   tab shows it.
5. **Command ideas from the report card:** the 💡 Ideas button suggests features based on
   what the bot already has (for example, "economy has no shop, but a `shop_items` table
   exists: finish it?").

---

## Phase 5: Website polish (from the user test)

- **A real idea box** on the landing page. What you type is kept through sign-up and becomes
  the first bot's description.
- **Signed in right after** creating the owner account (today you have to sign in again).
- **ZIP upload and drag-and-drop on the New bot page** (today it's hidden in Settings after
  the bot exists).
- **Run without required secrets** opens the secrets form instead of a crash loop. Install and
  start failures (pip errors) appear in the console, not only in a short status line.
- **Radio panel** on Highrise bots:
  - the `.pls` link with a Copy button, now playing and the queue, and a 3-step
    "put it in your room" guide;
  - a Kojy tool `radio_setup` and a starter bot "DJ" (`!play`, `!skip`, `!np`).
  - Today the radio works but nothing in the website or Kojy mentions it.
- **Settings → Account** can edit name, display name and timezone.
- **Old pages:** Intelligence, Marketplace (empty while billing is off) and Simulation leave
  the menu. The Security page keeps its real events list and loses the sample tabs.

---

## Appendix: every bug found, and where it's fixed

| # | Bug | Found by | Phase |
|---|---|---|---|
| 1 | Highrise SDK in every venv breaks newer libraries (wavelink) | Crii | 1.1 |
| 2 | `check_code` misses calls to functions that don't exist | Crii | 1.2 |
| 3 | Fake Discord: hybrid commands, cog failures, Client bots | Developer test | 1.3 |
| 4 | No check for `message_content` / persistent view IDs / permission checks | Crii | 1.4 |
| 5 | Unquoted `pip install x>=1` writes a file; `.rustup` in bot folders | Crii, developer test | 1.5 |
| 6 | Shell refuses without the sandbox, `run_command` doesn't | Developer test | 1.6 |
| 7 | Sign-in lockout also blocks reset; anyone can repeat it; reveals accounts | Developer test | 1.7 |
| 8 | Starter bots' `chunks()` doesn't split long lines | Developer test | 1.8 |
| 9 | Lint/metrics on unparsable files, `get_logs` wording, `set_entrypoint`, `:N` ports, `update_todo`, undo count | Developer test | 1.9 |
| 10 | Data export and admin stats ignore Python bots | Developer test | 1.9 |
| 11 | "New chat" doesn't clear; no entrypoint detection for `run:` bots | User test | 1.9 |
| 12 | Request size drifted to about 7,500 tokens | User test | 1.9 |
| 13 | Landing box isn't a real input; second sign-in after sign-up | User test | 5 |
| 14 | ZIP upload hidden; Run without secrets; console hides install errors | User test | 5 |
| 15 | Radio has no website or Kojy entry point | Developer test | 5 |
| 16 | Old sample pages | User test | 5 |
