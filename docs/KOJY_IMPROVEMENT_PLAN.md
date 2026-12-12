# KojyAI improvement plan (version 2: the big one)

Written after testing KojyAI three ways (December 2026):

- **as a user**: sign-up, the New bot page, the bot page, every panel, on desktop and phone;
- **as a developer**: typecheck, lint, 728 unit tests, build, 26 integration tests, then about
  65 of Kojy's tools driven one by one through a scripted AI, plus attacks on paths, ZIPs, SQL,
  the network and prompt injection;
- **on real bots**: the Crii Discord bot (15 cogs) that Kojy built, and the owner's Highrise
  bot, which runs without problems.

Version 1 of this plan fixed what testing found and added a report card. This version keeps
all of that and goes much further: Kojy gets smarter with all the AI keys you already have,
Discord, Telegram and Node.js bots become as good as Highrise bots, bots can't be lost, and
the website feels finished.

---

## What testing showed

KojyAI works: real bots run on it every day, the multi-AI hand-off keeps Kojy going, and its
safety rules held against every attack. What holds it back falls into seven areas.

1. **Environments break code silently.** Every bot gets `highrise-bot-sdk`, which pins
   `typing_extensions<4`. That breaks newer libraries in Discord bots: Crii's whole music cog
   never loads, and nothing says so.
2. **Checks say "fine" when the bot isn't.** `check_code` said *"no sure bugs"* about Crii, but
   `/coinflip` calls `db.get_wallet`, which doesn't exist. The fake Discord can't run hybrid
   commands, never mentions a cog that didn't load, and doesn't notice `message_content` is off.
3. **The owner can't see what works.** Nothing on the bot page says which commands work, which
   were tested, or which features are only half-built.
4. **Kojy uses your AIs only as spare tyres.** You have Mistral, Gemini, OpenAI and more, but
   they are only used one after another when the previous one fails. No AI checks another's
   work, replies are not streamed (you wait for the whole answer), Kojy can't look at a
   screenshot, and it doesn't say which AI answered.
5. **A bot can be lost.** The nightly backup is a database dump only. Every bot's code, its
   `bot.db`, its undo snapshots and its data backups live on one disk with no copy. Two runners
   can start at once (it happened during testing and Kojy answered twice). No bot has a memory
   limit, and when a bot goes down the only alert is inside the website.
6. **Only Highrise is first-class.** All 9 starter bots are Highrise. Discord bots have no
   starter, no analytics and a test harness that misses common code. Telegram is mentioned in
   Kojy's tools but has no starter and no test. Node.js bots (discord.js) can't run at all.
7. **The website has unfinished corners.** A landing "idea box" that isn't an input, a second
   sign-in after sign-up, ZIP upload hidden in Settings, sample pages, no dark mode, no account
   editing, no way to invite a collaborator, no two-step sign-in.

## The five goals

| Goal | In one sentence |
|---|---|
| **Proof** | Every bot has a report card and a test room, so "done" means tested. |
| **Power** | Kojy uses every AI you have, each for what it's best at, and one checks the other. |
| **Reach** | Highrise, Discord, Telegram and Node.js bots are all first-class, with many more starters. |
| **Never lose a bot** | Backups of everything, limits, alerts on your phone, and safe deploys with automatic rollback. |
| **Finished** | The website feels complete: smooth first five minutes, teams, dark mode, 2FA, no sample pages. |

## Ground rules

- **Working bots keep running exactly as today.** Any change to how bots install or run is
  proven on the acceptance bots first, and applies to new bots or by opt-in when there's any
  doubt.
- **Every item ships with a test.** Most items name the test that proves them.
- **Nothing new is required.** Every new service (Lavalink, push, S3, a search API) is
  optional, and KojyAI says clearly what's missing instead of failing.
- **One AI key must still be enough.** Multi-AI features switch on when two or more providers
  are configured.

## Acceptance bots

Every phase is checked against these, as Japalo was for hosting:

- **Crii** (Discord, 15 cogs): a fresh upload must show the music cog loading and flag
  `/coinflip`, the missing `message_content`, the ticket privacy leak and the shared button IDs.
- **The owner's Highrise bot**: must keep running exactly as today, with an all-green report
  card.
- **One fresh bot from each starter**, old and new: green report card on day one.
- **A Replit-style Discord bot** with `keep_alive.py` and a hardcoded token: imports cleanly.
- **A discord.js bot** (from Phase 8 on): installs and runs.

---

## The map

| # | Phase | What the owner sees | Size | Milestone |
|---|---|---|---|---|
| 1 | Fix everything found | Every bug from testing is fixed; Kojy's checks tell the truth | L | A |
| 2 | Report card | Every command ✅/❌, cogs, packages, secrets, intents; "Fix with Kojy" | L | B |
| 3 | Test room in the browser | Chat with your bot as fake users, click its buttons, save as a test | L | B |
| 4 | Kojy's brain: every AI you have | Streamed replies, screenshots, the right AI per job, a second AI reviews | L | C |
| 5 | Kojy builds better | Checklists per bot kind, locked dependencies, imports from Replit, auto `/help` | L | C |
| 6 | Highrise power tools | Live room panel, "say as bot", spots, 9 new starters, radio panel, room stats | XL | D |
| 7 | Discord first-class | 8 Discord starters, invite-link builder, command sync, Discord stats, music | L | D |
| 8 | More kinds of bots | Telegram, Node.js, Python version choice, a web address per bot, scheduled jobs | L | D |
| 9 | Never lose a bot | Backups of bot folders, memory limits, phone/Discord alerts, preview deploys, rollback | L | A (9.1–9.2) / E |
| 10 | Website: finished | Real idea box, onboarding, dark mode, teams, public bot pages, install as app | L | E |
| 11 | Security and accounts | Two-step sign-in, signed-in devices, token scanner, fair-use limits | M | E |
| 12 | Engineering health | End-to-end tests in CI with a scripted AI, lint ratchet, split big files, faster pages | L | runs alongside all |

### Milestones: what changes for the owner

| Milestone | Phases | The visible difference |
|---|---|---|
| **A: Everything works and nothing can be lost** | 1, 9.1, 9.2, 12.1–12.2 | Crii's music works, Kojy's checks are honest, every bot folder is backed up nightly, one runner at a time |
| **B: Proof** | 2, 3 | Every bot has a Checks tab and a Test room; Kojy finishes builds with a report card |
| **C: Smarter Kojy** | 4, 5 | Answers stream in word by word, you can paste screenshots, a second AI reviews each build, imports from Replit just work |
| **D: More bots** | 6, 7, 8 | 9 new Highrise starters, 8 Discord starters, Telegram and Node.js bots, a live room panel |
| **E: A finished product** | rest of 9, 10, 11 | Alerts on your phone, preview deploys with rollback, teams, 2FA, dark mode, public bot pages |

Order: A first (it makes everything after it safe). B needs A's honest checks. C, D and E can
run in parallel once B's command discovery exists, because Phases 4, 6 and 7 reuse it.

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
    `message` (fires `on_message`), `member_join` (fires `on_member_join`), `reaction_add`,
    and `modal_submit` (fills a modal's fields).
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
  - Blocking calls inside async handlers (`time.sleep`, `requests.get`, a plain `sqlite3`
    query in a loop), which freeze the whole bot.
  - `tree.sync()` called on every start without a guild (slow, and rate-limited by Discord).
- **Output:** these appear in `check_code` and on the report card (Phase 2), each with the
  exact fix.

### 1.5 Shell commands Kojy runs
- **Where:** the `run_command` case in `agent/tools.ts`.
- **Fix:** when a command has `pip install …>=…` or `>` inside a package spec without quotes,
  quote it or refuse with the quoted version. That is how Crii got a file named `4.5.0`.
  Run pip with `HOME` set to the venv, not the bot's folder, so `.rustup` and other caches
  stop appearing in bots. A stray file that is exactly a version number gets flagged by
  `check_code` with a one-click delete.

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
| Request size grew to about 7,500 tokens (the doc says about 5,800) | `toolsets.ts`, `prompt.ts` | A test that fails above 6,500 for a template bot's "hi" (see 4.8) |
| Audit log rows have no IP address | `audit` module, the request context | Record the client IP (behind the proxy's `X-Forwarded-For` only when trusted) and user agent |

### 1.10 Bot files can't vanish in local setups
- **Where:** `packages/shared/src/projects/files.ts:20`:
  `PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR ?? "./data/projects")`.
- **Today:** the default is relative to each app's own folder, so without the variable the API
  writes bots to `apps/api/data/projects` and the runner looks in `apps/runner/data/projects`.
  Files you upload "disappear" from the runner's point of view. It happened during testing.
- **Fix:** default to one folder at the repo root (found from the workspace file), and the
  runner's start-up check refuses to start, with a clear message, when the API and runner
  report different folders. The same goes for `VENVS_DIR`.

### 1.11 Only one runner at a time
- **Where:** `apps/runner/src/boot.ts`.
- **Today:** two runner processes can start against the same Redis and database. During
  testing a leftover runner answered every message a second time, with a different AI setup.
- **Fix:** a Redis lock with a heartbeat. A second runner waits and says so in its log, and
  takes over within 30 seconds if the first one dies. The Status page shows which runner is
  active and since when.
- **Test:** start two runners in an integration test; only one claims bots.

### 1.12 Web search that doesn't break
- **Where:** the web search in `apps/runner/src/agent/codeTools.ts`.
- **Today:** Kojy's web search scrapes DuckDuckGo's HTML page, which breaks whenever that page
  changes.
- **Fix:** use a search API when a key is set (any one of a few common ones), keep the scraper
  as the fallback, and when both fail tell Kojy "search is unavailable" instead of returning
  nothing. Add a weekly CI check that the scraper still parses a known query.

### 1.13 Installs behind a proxy
- **Today:** on a server behind an HTTPS proxy with its own certificate, `pip install` inside
  the sandbox failed until pip was configured system-wide.
- **Fix:** the Status page tests "can a bot reach PyPI?" as the sandbox user, and install
  errors that come from the network say *"can't reach PyPI: proxy or certificate problem"*
  with the setting to check, instead of a pip traceback.

**Phase 1 is done when** every row above has a test, CI is green, and a fresh upload of Crii
shows `/play` in the command list.

---

## Phase 2: The report card

**What the owner sees:** a **Checks** tab on every bot, and a card in the chat after every Kojy
build, upload or import:

```
Crii — checked 2 minutes ago                          [Test all] [Fix with Kojy]
Packages     ✅ 4 installed, no conflicts · ⚠ 1 known vulnerability (aiohttp)
Cogs         ✅ 15 of 15 loaded
Secrets      ✅ DISCORD_TOKEN works · ⚠ GUILD_ID not set (commands sync slowly)
Intents      ❌ message_content off, but levels.py and ! commands need it
Commands     44 ✅   2 ❌   3 not testable here
  ❌ /coinflip   core.db has no get_wallet (games.py:20)
  ❌ /dice       same
  ⚠ /warnings   anyone can read anyone's warnings
Unfinished   tables never used: reminders, shop_items, inventories, automod_settings
Health       ✅ up 6 days · 0 crashes · 140 MB memory
```

**How it works:**
- **Find the commands automatically.**
  - Discord: the fake run already lists `tree.walk_commands()` and prefix commands.
  - Highrise: `codeintel.py` reads `on_chat`/`on_whisper` for comparisons like
    `cmd == "!x"`, `text.startswith("!x")` and dict dispatch.
  - Telegram (Phase 8): `CommandHandler("x", …)` registrations.
- **One smoke test per command,** made automatically: Discord slash commands with sample
  arguments built from their types, Highrise commands as a chat line. A command is ✅ when it
  answers without an error. The owner can turn a smoke test into a saved test with expected
  text.
- **A new `report` runner action** collects the check results (Phase 1.1–1.4), smoke-test
  results, secrets status (`test_secrets`), presence, incidents and package audit (5.8). It's
  stored per bot with its history, so the tab can show "2 ❌ fixed since yesterday".
- **Kojy's rule:** a build request ends with the report card. Kojy says "done" only when it is
  green, or it explains each red line and asks.
- **Fix with Kojy** sends the red lines to Kojy as one task, and the card re-runs when it ends.
- **The daily check-up** (`checkup.ts`) runs the report card too, and only bothers the owner
  when something went from green to red.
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
  - the bot's answers appear as chat, whispers, emotes and moves, on a simple top-down map of
    the room that shows where everyone stands;
  - an error appears inline with an "Ask Kojy" button.
- **Discord:**
  - a slash-command picker built from the discovered commands, with a form for their options;
  - embeds drawn as cards, and the bot's buttons, selects and modals clickable (Phase 1.3);
  - a "member joins" and "react" button for event handlers.
- **Telegram** (after Phase 8): a chat with inline keyboards.
- **"Save as test"** turns the session into a saved test, so Kojy's `run_saved_tests` keeps it
  working.
- **"Replay with fixed code":** after Kojy fixes something, replay the same session and see
  the difference side by side.
- **How:** run `mockRoom.ts` and `discordtest.py` in an interactive mode (the process stays
  up and takes events over stdin) behind a WebSocket like the Shell's. Each session uses a
  temporary copy of the bot, as Kojy's tests already do, and is stopped after 10 minutes idle.

**Done when** the owner can run `!daily` and `!balance` on the Economy starter bot, and
`/poll create` then click a vote in Crii, all from the browser.

---

## Phase 4: Kojy's brain, using every AI you have

Today the lanes (Mistral, Gemini, the gateways, Groq) are tried one after another, and the
next one is used only when the previous one fails. This phase puts all of them to work.

### 4.1 Streamed replies
- **What the owner sees:** Kojy's words appear as they are written, as in any modern AI chat,
  instead of the whole message appearing at the end.
- **Where:** `apps/runner/src/agent/groq.ts` (no streaming today), the chat WebSocket
  (`chat_update` already exists), `ChatTab.tsx`.
- **How:** use `stream: true` on the OpenAI-compatible lanes, send text pieces over the
  WebSocket every 100 ms, and save the final message as today. Tool calls are still collected
  whole. A lane that can't stream falls back to today's behaviour.
- **Done when:** the first words show in under 2 seconds on Mistral and Gemini.

### 4.2 The right AI for each job
- **What the owner sees:** Settings → AI lists your providers and three jobs: **Think** (plans,
  hard bugs, final review), **Work** (the tool-calling loop), **Quick** (titles, summaries,
  the work log). Sensible defaults are chosen from the models you have; you can drag to
  change them.
- **Where:** `groq.ts` (lanes), `agent.ts` (which call is which job), a new settings page.
  `AGENT_LANE_ORDER` stays as the server-wide default.
- **Why:** the strongest model is used where it matters, the fastest for the many small tool
  steps, and the cheapest for summaries. Faster answers and fewer rate-limit hits.
- **Fallback stays:** if a job's AI fails, the next one takes over, exactly as today.

### 4.3 A second AI checks the work
- **What the owner sees:** under a finished build, a small chip: *"Reviewed by Gemini: 2 notes"*.
  Click to read them. Kojy fixes what it agrees with and says why it skips the rest.
- **How:** after a build, a **different provider** reads the request, the diff and the bot-kind
  checklist (Phase 5.1) and lists only concrete problems. It reuses the self-review step
  (`REVIEW_NOTE` in `agent.ts`). Only on when two or more providers are set, and only for
  changes over a size threshold, so small edits stay fast.
- **Done when:** on a seeded set of 20 known-bad changes, the second review catches at least
  half of what the first pass missed.

### 4.4 Say which AI answered, and why it switched
- **What the owner sees:** a small label on each reply ("Mistral Large"). When Kojy switches:
  *"Mistral hit its rate limit, Gemini took over"*. Today the hand-off is invisible.
- **Where:** `groq.ts` already knows the lane; send it with the message. `AiUsage.tsx` shows
  per-provider totals.

### 4.5 An AI settings page
- **What the owner sees:** each provider with ✅/❌ for its key, a Test button, today's
  requests and tokens, rate-limit hits, and the model each job uses. Keys are still set as
  server secrets; the page never shows them.
- **Why:** today the only way to see or reorder providers is environment variables.

### 4.6 Screenshots, logs and files in the chat
- **What the owner sees:** a paperclip and paste support. Paste a screenshot of a Discord
  error or a Highrise chat, drop a log file or a single `.py` file, and Kojy reads it.
- **How:** images go to a lane that can see images (Gemini, OpenAI and Mistral all have
  such models). If none is configured, Kojy says so. Text files are attached as text with a
  size cap. ZIPs keep today's upload path. Today `ChatTab.tsx` accepts only a ZIP.

### 4.7 A better chat
- Markdown with code blocks and a Copy button on each.
- **Edit and resend** your last message; **Retry with another AI**.
- **Quick buttons** under Kojy's answers: *Run it*, *Test it*, *Show the change*, *Undo*.
- **Live plan card:** when Kojy proposes a plan (`propose_plan`), it shows as a checklist that
  ticks off as `update_todo` runs.
- **Search past chats** for a bot.
- **"What Kojy knows about this bot":** the notes Kojy keeps (`remember`) are visible and
  editable, so you can correct a wrong assumption once instead of every chat.

### 4.8 Smaller, cheaper requests
- **Where:** `toolsets.ts`, `prompt.ts`.
- **Fix:** a test that fails when a template bot's "hi" goes over 6,500 tokens; shorter tool
  descriptions; the fixed part of the prompt first and the changing part last, so providers
  that cache repeated prefixes charge less and answer faster.
- **Done when:** the "hi" request is back under 6,000 tokens and stays there.

### 4.9 Kojy in the console
- Errors in the console get an **"Explain"** button: Kojy explains that one error in two
  sentences, using the Quick job, without starting a full task.

---

## Phase 5: Kojy builds better

### 5.1 A checklist per kind of bot
Used when Kojy writes code, in its final self-review, and by the second reviewer (4.3):
- **Discord:** intents match what the code reads; mod commands have permission checks;
  persistent views have unique IDs and are re-registered; errors are shown privately;
  `GUILD_ID` sync; no blocking calls in handlers.
- **Highrise:** whispers handled as well as chat; messages split under the length limit;
  cooldowns; moderator-rights fallbacks; the emote IDs come from `find_emotes`.
- **Telegram:** handlers registered; long messages split; no blocking calls.

### 5.2 Cross-file check after every edit
If Kojy calls a function from another file of the bot, it must exist: the `check_code` sure
bugs from 1.2 run as part of every edit, not only when asked.

### 5.3 No half-built features
The report card lists tables never queried, settings never read, and commands mentioned in
help text that don't exist. Kojy either finishes them or says they're planned.

### 5.4 Locked dependencies
Once a bot has run 10 minutes without a crash, save `pip freeze` as `requirements.lock`.
Restarts install from the lock, so "it worked yesterday" stays true when a library releases a
breaking version. `add_package` updates the lock, and the Code tab shows it.

### 5.5 Ideas from the report card
The 💡 Ideas button suggests features based on what the bot already has (for example,
"economy has no shop, but a `shop_items` table exists: finish it?").

### 5.6 `/help` and "About this bot" that stay true
- Kojy keeps the bot's `!help` or `/help` in sync with the discovered commands, so help never
  lists a command that doesn't exist.
- An **About** page per bot: what it does, its commands, its secrets, its data tables, written
  by Kojy and refreshed after each build. Also saved as `README.md` in the bot.

### 5.7 Import from anywhere
- **Replit:** read `.replit` for the run command and set `run:`; remove the `keep_alive.py`
  web-server trick (KojyAI keeps bots up); replace Replit DB calls with a small SQLite shim.
- **A hardcoded token** found in uploaded code: one click **Move to Secrets** saves it as a
  secret and rewrites the line to read it from the environment.
- **GitHub:** the Git tab already imports. Add "watch this branch": pull and restart when it
  changes, with the report card as a gate.
- **Done when:** the Replit-style acceptance bot imports and runs with no manual edits.

### 5.8 Package health
- Known vulnerabilities in the bot's packages appear on the report card (from a vulnerability
  database), with the safe version.
- **"Update packages safely":** update in a temporary copy, run the smoke tests and saved
  tests, and only then replace the lock. If anything goes red, nothing changes.

### 5.9 Big guided refactors
"Split this 900-line file into cogs" or "move this bot's data from JSON files to SQLite" as
guided tasks: Kojy runs the smoke tests before and after, and undoes everything if they
differ.

---

## Phase 6: Highrise power tools

### 6.1 Live room panel
- **What the owner sees:** on a running Highrise bot, a panel showing who is in the room, the
  live chat, and a **Say as bot** box. Buttons to make the bot emote, move, or whisper someone.
- **How:** `launcher.py` and `presence.ts` already report room activity. Add a small command
  channel from the website to the running bot through the launcher (stdin input already
  exists as `sendInput`).
- **Done when:** the owner types in the box and the bot says it in the real room.

### 6.2 Spots
- Stand where you want in Highrise and type `!spot stage` (owner only). The launcher saves
  the position to `spots.json`. Kojy's tools read it, so "make `!stage` teleport people to
  the stage" just works. The web shows the list with rename and delete.

### 6.3 Emotes and outfits
- An emote browser on the bot page (from the catalog `find_emotes` already uses), with Copy ID.
- An outfit helper: Kojy can look up items and set the bot's outfit, where Highrise's public
  Web API allows.

### 6.4 Nine new Highrise starters (9 today → 18)
Each ships with saved tests and a green report card on day one:
1. **DJ / Radio**: `!play`, `!skip`, `!np`, wired to KojyAI's radio (6.5).
2. **Teleport**: spots (6.2), `!tp`, owner-only areas.
3. **Casino games**: slots, blackjack, coin flip, on points (never real gold).
4. **VIP gate**: a list of VIPs, a VIP area, auto-teleport non-VIPs out.
5. **Follow me**: the bot follows a user around the room.
6. **Tip goals**: a goal bar announced in chat, top tippers, thank-you emotes.
7. **Quests**: daily tasks (chat, emote, tip) with rewards.
8. **Leveling**: XP for chatting, levels, a leaderboard.
9. **Giveaway**: enter with a command, timed draw, winner announced.

### 6.5 Radio panel
- The `.pls` link with a Copy button, now playing and the queue, and a 3-step "put it in your
  room" guide.
- A Kojy tool `radio_setup` that wires a bot to the radio (`KOJY_RADIO_TOKEN` already exists).
- Today the radio works (`/radio/<id>.pls`, `stream.mp3`, `now`, request/skip/clear) but nothing
  in the website or Kojy mentions it.

### 6.6 Room stats
- Visitors per hour, busiest times, top chatters, tips over time, most-used commands. Built from
  the room activity the launcher already reports, stored in the analytics tables, shown on the
  bot page.

### 6.7 One bot, many rooms
- A **Copy to another room** button: the same code runs as a second bot with its own room ID
  and secrets, and changes can be pushed to all copies at once.

---

## Phase 7: Discord first-class

### 7.1 Eight Discord starters
Each with the Phase 5.1 checklist built in and a green report card on day one:
moderation (warn/kick/ban/timeout with permission checks and a log channel), economy,
tickets (private channels and a separate staff role setting), leveling (with
`message_content` on), welcome and auto-role, polls and suggestions (unique button IDs,
re-registered views), reaction roles, and music (7.5).

### 7.2 Invite link builder
- **What the owner sees:** an **Invite** button on Discord bots. It builds the invite link
  with the `bot` and `applications.commands` scopes and the permission number the code
  actually needs (it reads which actions the code uses: kick, ban, manage roles, send
  messages…). It also lists the privileged intents to switch on in the Developer Portal.
- **Where:** `agent/discord.ts`, which already checks intents, the token and the guild against
  real Discord.

### 7.3 Command sync status
- Shows whether commands are synced globally or to one server, when they last synced, and a
  **Sync to my test server now** button. Explains why new slash commands can take a while to
  appear globally.

### 7.4 Discord stats
- Servers, members, commands used per day, errors per command, slowest commands.
- **How:** today `launcher.py` reports activity for Highrise only. Add discord.py hooks (command
  completion and command error events) that report the same way.

### 7.5 Music that works
- Phase 1.1 makes wavelink import. Then: an optional Lavalink service (a Docker Compose
  profile) that music bots connect to automatically, so the owner doesn't have to host one.
  The owner chooses which sources it plays.

---

## Phase 8: More kinds of bots

### 8.1 Telegram
- Telegram is mentioned in Kojy's tools and prompt, but there is no starter and no test.
- Add a Telegram starter (commands, inline keyboard, group moderation basics) and a fake
  Telegram for tests, built like `discordtest.py`.
- `detectEntrypoint` (1.9) already suggests `run:` for `run_polling(`.

### 8.2 Node.js bots
- **Today:** the supervisor runs Python only.
- **Add:** a bot with a `package.json` gets `npm ci` (or `npm install` without a lock) and runs
  its `start` script, with the same restarts, logs, secrets, sandbox and backups as Python
  bots. Kojy's read, edit, search and run tools work as today; the Python-only checks say so.
- A discord.js starter.
- **Done when:** the discord.js acceptance bot installs, runs and restarts after a crash.

### 8.3 Choose the Python version
- Per bot: 3.11, 3.12 or 3.13, installed with `uv`. Today every bot uses one `PYTHON_BIN`.
  Libraries that don't support the newest version yet stop being a mystery.

### 8.4 A web address per bot
- Bots that serve HTTP (a webhook, a small dashboard, a Flask page) get an address on the
  server, proxied by the API. Optional password protection. This replaces the Replit
  `keep_alive` habit with something useful.

### 8.5 Scheduled jobs
- "Run `report.py` every day at 09:00": a scheduled job for scripts that are not long-running,
  with logs and failure alerts like a bot.

---

## Phase 9: Never lose a bot

### 9.1 Back up bot folders, not only the database
- **Today:** the nightly backup (`apps/worker/src/processors/index.ts`) runs `pg_dump` only.
  Bot code, `bot.db` files, undo snapshots (`.snapshots`) and data backups (`.data-backups`)
  are all on the projects volume, with no copy.
- **Fix:** the same nightly job also packs the projects folder (without venvs, which are
  rebuilt), with the same retention and the same optional S3 copy.
- **What the owner sees:** **Download a backup** on each bot, and **Restore this bot from
  last night** (or any of the last 14 nights).
- **Done when:** a test deletes a bot folder and restores it, with its `bot.db`, from the
  backup.

### 9.2 One runner at a time
See 1.11. Listed here too because it protects bots, not only chat.

### 9.3 Limits per bot
- A memory limit (default 512 MB, changeable), a CPU share, a process limit, and a disk
  warning.
- **What the owner sees:** a live CPU and memory graph on the bot page, and *"using 480 MB
  of 512 MB"* before anything is stopped. Out of memory becomes an incident with Kojy's
  explanation (`profile_code` can find what grows).
- **Why:** today one runaway bot can slow every other bot on the server.

### 9.4 Alerts that reach you
- **Today:** notifications exist only inside the website (list, mark read).
- **Add:** per-bot alerts by email (the worker can already send email), a Discord webhook, a
  Telegram message, or a phone push notification (10.6).
- **What triggers them:** a crash loop, down for more than N minutes, out of memory, a secret
  that stopped working, the daily check-up going from green to red. Quiet hours, and one
  message per problem, not one per crash.

### 9.5 Preview deploys and automatic rollback
- **Preview:** run the new version with a second token or in a test room for a few minutes,
  with the report card as a gate, then swap it in with one click.
- **Rollback:** if a new version crash-loops in its first 5 minutes, go back to the last
  version that ran fine (`saveKnownGood` already records it) and tell the owner what happened.
  Kojy's automatic fixes already undo themselves when they fail; this covers every change.

### 9.6 Updating KojyAI without dropping bots
- When KojyAI itself updates, bots restart one by one with a status line ("server updating"),
  instead of all at once. A banner on the website says an update is happening.

### 9.7 Uptime and history
- A 30-day uptime percentage per bot, and a timeline of incidents and fixes (`incidents.ts`
  already records them).
- Searchable logs with a time picker and a Download button.

### 9.8 A weekly report
- An optional weekly email per owner: each bot's uptime, top commands, errors Kojy fixed, and
  one idea. Something to look forward to, and an early warning.

### 9.9 Disk hygiene
- Venvs of deleted bots are removed, the pip cache is shared, and the Status page warns at 80%
  disk use.

---

## Phase 10: The website feels finished

### 10.1 The first five minutes
- **A real idea box** on the landing page. What you type is kept through sign-up and becomes
  the first bot's description. (Today it's an animation, not an input.)
- **Signed in right after** creating the owner account (today you sign in again).
- **ZIP upload and drag-and-drop on the New bot page** (today it's hidden in Settings after
  the bot exists).
- **A starter gallery** with a picture, the command list and "what it does" for each of the
  starters, filtered by Highrise, Discord and Telegram.
- **A 3-step tour** the first time you open a bot: chat with Kojy, Run, Checks.

### 10.2 The bot page
- **Run without required secrets** opens the secrets form instead of a crash loop.
- Install and start failures (pip errors) appear in the console, not only in a short status line.
- **Versions:** a timeline of every change (Kojy's, yours, uploads, Git pulls), compare any two,
  restore any one.
- **Keyboard shortcuts** (run, stop, search, new chat) and **Ctrl+K search** across bots,
  files, commands and chats.

### 10.3 Dark mode
- A light, dark and "follow my device" setting. Today there is none.

### 10.4 Account
- Settings → Account can edit name, display name, email and timezone.
- **Delete my account** with an export first (the GDPR export exists; 1.9 makes it complete).

### 10.5 Teams
- **Invite people by email** as Owner, Editor (can chat with Kojy and edit code) or Viewer
  (logs and status). The `org_members` table exists with an `invited_by` column, but there's
  no invite flow.
- Per-bot access, and an activity feed of who changed what (the audit log already records it).

### 10.6 Install as an app
- KojyAI can be installed on a phone's home screen and sends push notifications for alerts
  (9.4). The mobile layout is already good, so this is mostly the app manifest and push.

### 10.7 Public bot pages
- Optional, per bot: a public page with its name, description, command list (from the report
  card), live status and, for Discord, the invite button (7.2). Something to share with a
  community.

### 10.8 Clean menus
- Intelligence, Marketplace (empty while billing is off) and Simulation leave the menu. The
  Security page keeps its real events list and loses the sample tabs. Every page uses the same
  components as the bot page.

---

## Phase 11: Security and accounts

### 11.1 Lockout fix
See 1.7.

### 11.2 Two-step sign-in
- An authenticator app code (TOTP) and 10 recovery codes. Optional for everyone; the server
  owner can require it for admins.

### 11.3 Signed-in devices
- A list of sessions with device, place and last use, and **Sign out** per device or **Sign
  out everywhere**. The `sessions` table already exists.

### 11.4 A token scanner
- On every upload, every Kojy write and every Git commit, look for Discord tokens, Highrise
  API tokens and common AI keys in the code. Block the commit to Git, and offer **Move to
  Secrets** (5.7). If a token ever appeared in a log, show a "rotate this token" reminder with
  a link to where to do it.

### 11.5 Fair use on shared servers
- Optional per-user daily limits on Kojy requests and tokens, and an admin view of who used
  what. Protects one owner's AI quota from one heavy user.

### 11.6 Error responses
- A test that, in production mode, no API error response contains a stack trace or a file path.

### 11.7 The audit log
- Records the IP (1.9) and user agent, and the owner can filter by person, bot and action.

---

## Phase 12: Engineering health

This phase runs alongside the others. It is what makes a plan this size safe to ship.

### 12.1 End-to-end tests in CI, with a scripted AI
- **Today:** `test:e2e` exists but isn't in CI, and nothing tests Kojy end to end without a
  real AI.
- **Add:** a small scripted, OpenAI-compatible fake AI (built during this testing: a message
  says which tool calls to play, one per AI call). CI starts the stack with it, and Playwright
  drives the website: sign up → create a bot → Kojy edits a file → Run → Checks tab green.
- **Then:** one scripted test per Kojy tool. About 65 tools were checked by hand during this
  testing; CI should check them on every change.

### 12.2 No skipped tests
- `work-log-db` and `rate-limiter-lockout` are skipped today. Run them in CI with Postgres and
  Redis services.
- Integration tests read `API_PORT` everywhere (local runs failed until it was set instead of
  `PORT`).

### 12.3 A lint ratchet
- 1,084 lint warnings today (api 553, engine 85, web 446). CI fails if the count goes up, and
  each milestone removes a quarter of what's left.

### 12.4 Split the biggest files
- `agent.ts` (1,592 lines) and `tools.ts` (1,092 lines) become modules by area (files, run,
  data, Discord, Highrise), with tests written first and no change in behaviour.

### 12.5 Faster pages
- The build warns about a very large web bundle. Load the code editor (Monaco), admin pages and
  charts only when opened. Faster first load on phones.

### 12.6 One-command developer setup
- `pnpm dev:up`: Postgres with pgvector and Redis in Docker, a seeded owner account, the fake
  AI for offline work, and `PROJECTS_DIR`/`VENVS_DIR` set (1.10).

### 12.7 Docs that match the code
- `docs/Home.md` says the database is MySQL 8 (it's Postgres); the README's clone command points
  at another repository. Add an architecture page and a "how Kojy's tools work" page.

### 12.8 Remove old code
- After an export and a check that no live bot uses them: the composer, delegation,
  simulation, intelligence and marketplace modules, their worker jobs (`composerRun`,
  `delegationRun`, `simulationRun`) and the old JS bot runtime. Less code to secure, test and
  understand.

### 12.9 Speed budgets in CI
- Time to Kojy's first word (4.1), page load on a slow phone profile, and bot start time are
  measured on every change; CI warns when one gets 20% worse.

---

## How we'll know it worked

| Measure | Today | Target |
|---|---|---|
| Kojy builds that end with a green report card | not measured | 80% |
| Commands with at least one passing test, per bot | not measured | 90% |
| Time to Kojy's first word | whole reply at once | under 2 s |
| Bots that can be restored after a disk loss | 0 (database only) | all |
| Time from "bot went down" to the owner knowing | when they open the website | under 2 min |
| Starter bots | 9 (all Highrise) | 18 Highrise + 8 Discord + Telegram + discord.js |
| Lint warnings | 1,084 | under 300 |
| Kojy tools covered by automatic tests | checked by hand | all |
| Request size for "hi" | about 7,500 tokens | under 6,000 |

---

## Appendix A: every bug and gap, and where it's fixed

| # | Bug or gap | Found by | Phase |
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
| 12 | Request size drifted to about 7,500 tokens | User test | 1.9, 4.8 |
| 13 | Audit log rows have no IP | Developer test | 1.9, 11.7 |
| 14 | `PROJECTS_DIR` default differs between API and runner; files "vanish" | Developer test | 1.10 |
| 15 | Two runners can run at once; Kojy answers twice | Developer test | 1.11 |
| 16 | Web search relies on scraping one HTML page | Code review | 1.12 |
| 17 | Installs behind an HTTPS proxy fail with an unclear pip error | Developer test | 1.13 |
| 18 | Landing box isn't a real input; second sign-in after sign-up | User test | 10.1 |
| 19 | ZIP upload hidden; Run without secrets; console hides install errors | User test | 10.1, 10.2 |
| 20 | Radio has no website or Kojy entry point | Developer test | 6.5 |
| 21 | Old sample pages | User test | 10.8 |
| 22 | Nightly backup is the database only; bot code and `bot.db` have no copy | Code review | 9.1 |
| 23 | No alerts outside the website when a bot goes down | Code review | 9.4 |
| 24 | No memory or CPU limit per bot | Code review | 9.3 |
| 25 | Kojy's replies aren't streamed | Code review | 4.1 |
| 26 | The chat takes only ZIPs: no screenshots, logs or single files | Code review | 4.6 |
| 27 | AI providers used only as fallbacks; no second opinion; hand-offs invisible | Code review | 4.2–4.5 |
| 28 | All starters are Highrise; no Discord starters or Discord stats | Code review | 7 |
| 29 | Telegram mentioned but no starter or test | Code review | 8.1 |
| 30 | Node.js bots can't run | Code review | 8.2 |
| 31 | No dark mode, no account editing, no team invites | User test, code review | 10.3–10.5 |
| 32 | No two-step sign-in, no list of signed-in devices | Code review | 11.2, 11.3 |
| 33 | End-to-end tests not in CI; 2 test files skipped | Developer test | 12.1, 12.2 |
| 34 | 1,084 lint warnings; two files over 1,000 lines; large web bundle | Developer test | 12.3–12.5 |
| 35 | Docs say MySQL; README clone URL points elsewhere | Code review | 12.7 |
