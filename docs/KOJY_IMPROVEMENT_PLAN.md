# KojyAI improvement plan, step by step

Written after testing KojyAI three ways (December 2026):

- **as a user**: sign-up, the New bot page, the bot page, every panel, on desktop and phone;
- **as a developer**: typecheck, lint, 728 unit tests, build, 26 integration tests, then about
  65 of Kojy's tools driven one by one through a scripted AI, plus attacks on paths, ZIPs, SQL,
  the network and prompt injection;
- **on real bots**: the Crii Discord bot (15 cogs) that Kojy built, and the owner's Highrise
  bot, which runs without problems.

> **Status: all 42 steps are built**, each with its own tests, on the branch
> `claude/exciting-hawking-s5nizi`. What was kept back from step 42: the classic JS bots
> (and the Intelligence and Delegation APIs they use) stay, because existing bots may run on
> them; and most of the remaining lint warnings are loose typing (`any`, `!`), not bugs.

## The plan in one paragraph

Today Kojy writes a bot and you find out whether it works by trying it yourself. Your AI keys
are only used as backups for each other. Only Highrise bots are really well supported. And if
the server's disk failed, every bot's code and data would be gone. This plan fixes that in
**42 steps, grouped into 5 stages**:

| Stage | Steps | What changes for you |
|---|---|---|
| **A. Fix everything and protect your bots** | 1–12 | Every bug found is fixed (Crii's music works), Kojy's checks tell the truth, every bot is backed up nightly |
| **B. Proof** | 13–16 | Every bot gets a report card (every command ✅ or ❌) and a test room in the browser |
| **C. A smarter Kojy** | 17–27 | Answers appear as they're written, you can paste screenshots, each AI does what it's best at, a second AI checks the work |
| **D. More kinds of bots** | 28–34 | A live room panel for Highrise, 9 new Highrise starters, 8 Discord starters, Telegram and Node.js bots |
| **E. A finished product** | 35–42 | Alerts on your phone, automatic rollback of bad updates, dark mode, teams, two-step sign-in |

**Why this order:** Stage A comes first because every later step stands on it. A report card
(Stage B) is useless if the checks under it lie, and new features are risky while bots have no
backups. Stage B comes next because Stages C and D reuse its "find every command" step. After
B, stages C, D and E can be built in any order, or at the same time.

## Promises that hold for every step

- **Your working bots keep running exactly as today.** Any change to how bots install or run
  is tried on the test bots below first.
- **Every step comes with a test** that proves it works and keeps working.
- **Nothing new is required.** Extra services (a music server, phone alerts, cloud backups, a
  search key) are optional. When one is missing, KojyAI says so instead of breaking.
- **One AI key is still enough.** Features that use several AIs switch on when you have two
  or more.

## The test bots

Every stage is checked against these:

- **Crii** (Discord, 15 cogs): a fresh upload must load the music cog, and flag `/coinflip`,
  the missing `message_content` setting, the ticket privacy leak and the shared button IDs.
- **Your Highrise bot**: must keep running exactly as today.
- **A fresh bot from every starter**: must pass all its checks on day one.
- **A Replit-style Discord bot** with `keep_alive.py` and a token written in the code: must
  import cleanly.
- **A discord.js bot** (from step 34): must install and run.

## Words used in this plan

- **Venv**: the private folder of Python packages each bot gets.
- **Fake Discord / fake room**: a pretend Discord server or Highrise room that KojyAI runs your
  bot in for testing. Nothing reaches the real one.
- **Smoke test**: the simplest test of a command: run it once and check it answers without an
  error.
- **Report card**: a page listing every check and every command of a bot as ✅ or ❌ (step 15).
- **Sandbox**: a locked-down user that bots and Kojy's commands run as, so they can't read the
  server's own secrets.
- **Lane**: one AI provider Kojy can use (Mistral, Gemini, OpenAI through a gateway, Groq…).

Each step below says what's wrong today, what we'll do, what you'll see, and how we'll know
it's done. The last line of each step says where it lives in the code, for whoever builds it.

---

# Stage A: Fix everything and protect your bots

### Step 1. Give each bot only the packages it needs
- **Today:** every bot gets the Highrise package, even Discord bots. That package forces an
  old version of a library (`typing_extensions` below 4), so newer libraries like wavelink
  can't load. That's why Crii's music commands never appear, and nothing tells you.
- **We'll do:** install the Highrise package only for Highrise bots. After every install,
  check that all packages fit together, and that each package the code imports really loads.
- **You'll see:** Crii's `/play` works. If a package can't load, the console says which one and
  why in one line (*"wavelink can't load: it needs typing_extensions ≥ 4.5, but 3.10 is
  installed"*), and Kojy can fix it.
- **Your Highrise bot:** gets exactly the same packages as today.
- **Done when:** a fresh Crii upload loads its music cog.
- **Code:** `apps/runner/src/supervisor.ts:110` (`BASE_REQUIREMENTS`), the install at about
  line 1051; `pip check` and an import test using the imports `codecheck.py` already finds.

### Step 2. Make Kojy's code check tell the truth
- **Today:** Kojy's `check_code` said *"no sure bugs"* about Crii, but `/coinflip` and `/dice`
  call `db.get_wallet`, which doesn't exist. Another tool found it, but buried in 121 warnings.
- **We'll do:** add a short **sure bugs** list with only mistakes that are never false alarms:
  calling a function your own code doesn't have, using a name that doesn't exist, the wrong
  number of arguments, importing your own file that isn't there. Also load every Discord cog
  for real and list any that fail.
- **You'll see:** *"games.py line 20: core.db has no get_wallet"*, at the top, every time.
- **Done when:** on Crii it lists the 6 bad calls and nothing else; a clean starter bot still
  says "no sure bugs".
- **Code:** `apps/runner/src/codecheck.py`, the `check_code` case in `agent/tools.ts`
  (mypy codes `attr-defined`, `name-defined`, `call-arg` on the project's own modules).

### Step 3. Make the fake Discord handle real bots
- **Today:** when Kojy tests a Discord bot, its fake Discord can't run hybrid commands (10 of
  Crii's commands fail inside the test, not inside the bot), never mentions a cog that didn't
  load, and gives no answer at all for bots built on `discord.Client`.
- **We'll do:** support hybrid commands, report every cog that fails to load, support
  `discord.Client` bots, and always report an error instead of going silent. Add new test
  actions: click a button, send a plain message, a member joins, add a reaction, fill in a
  form (modal).
- **You'll see:** Kojy's Discord tests match what real users would get.
- **Done when:** Crii's `/balance`, `/daily` and `/leaderboard` pass in the test, and a
  `discord.Client` bot runs.
- **Code:** `apps/runner/src/discordtest.py` (async `ctx.send`/`ctx.reply` fakes, a wrapped
  `load_extension`, find the tree on the client, an error event before `os._exit`).

### Step 4. Catch common Discord mistakes
- **Today:** none of these are checked, and Crii has most of them.
- **We'll do:** warn when:
  - the code reads message text but never turns on the `message_content` setting (Crii's
    leveling never gives XP and its `!` commands are dead because of this);
  - many buttons share one ID (Crii's suggestion votes all go to the last suggestion after a
    restart);
  - buttons that should keep working after a restart are never re-registered (Crii's "Close
    Ticket" button dies after a restart);
  - a moderation command has no permission check (anyone can run Crii's `/warnings`);
  - a role saved for one thing is used to grant access to another (Crii's auto-role becomes
    ticket staff, so every new member can read every ticket);
  - a slow call freezes the whole bot (`time.sleep`, `requests.get` inside a command);
  - commands are re-synced to all of Discord on every start (slow, and Discord limits it).
- **You'll see:** each warning with the exact fix, in Kojy's checks and on the report card.
- **Done when:** a fresh Crii upload shows all five of its problems.
- **Code:** `apps/runner/src/agent/discord.ts`, plus a small code scan in `codeintel.py`.

### Step 5. Fix the commands Kojy runs for you
- **Today:** Kojy ran `pip install wavelink>=4.5.0` without quotes, and the shell turned it
  into a file named `4.5.0` in Crii's folder. Installs also leave tool folders like `.rustup`
  in bot folders.
- **We'll do:** quote package versions automatically, keep install leftovers out of bot
  folders, and flag stray files named like a version number with a one-click delete.
- **Code:** the `run_command` case in `agent/tools.ts` (quote specs; pip's `HOME` set to the
  venv, not the bot folder).

### Step 6. One safety rule for running commands
- **Today:** on a server without the sandbox, the Shell tab refuses to open (good), but Kojy's
  own commands still run with full access to the server.
- **We'll do:** both follow the same rule. Without the sandbox, both refuse, unless the owner
  turns the sandbox off on purpose; then the Status page shows a red warning. The normal
  Docker install already has the sandbox, so it notices nothing.
- **Code:** `apps/runner/src/sandbox.ts`, `terminal.ts`, `run_command`/`run_python` in `tools.ts`.

### Step 7. Nobody can lock you out of your account
- **Today:** after 5 wrong passwords an account is locked for 15 minutes, and the lock also
  blocks password reset. Anyone who knows your email can keep you locked out. The different
  messages also reveal which emails have accounts.
- **We'll do:** count wrong passwords per account **and** per internet address, give password
  reset its own separate limit, and give the same answer for unknown emails.
- **Done when:** a test shows a stranger can't lock you out, and you can always reset your
  password. That test exists today but is switched off; it gets switched on.
- **Code:** `apps/api/src/modules/auth/router.ts` (around lines 300 and 490),
  `tests/security/rate-limiter-lockout.test.ts`.

### Step 8. Fix the smaller bugs
| What's wrong today | What changes | Code |
|---|---|---|
| Starter bots cut long messages only at line breaks, so one long line can be too long for Highrise | Split long lines too, at a space when possible | `packages/shared/templates/_common.py` `chunks()`, then regenerate the 9 starters |
| Kojy's lint and metrics tools say "no problems" about a file that doesn't even parse | Say "bot.py doesn't parse (line N)" first | `opsTools.ts`, `perfTools.ts` |
| Logs say "back in the room after 5s" for runs that never got in | Say it only when the bot really is in the room | `botHealth.ts` |
| Kojy can set a start point to a class that doesn't exist | Check the class before saving | `set_entrypoint` in `tools.ts` |
| A status message shows `highrise.game:N` instead of the real address | Only replace numbers in the internal grouping key, never in the message you see | `supervisor.ts`, `incidents.ts` |
| A wrong to-do list call gets the unhelpful answer "Give the steps." | Say what shape is expected | `update_todo` in `tools.ts` |
| Undo says it restored 2 files when 1 changed | Count only files that really changed | `undo_changes` in `tools.ts` |
| "Download my data" and admin stats skip Python bots ("bots: 0") | Include bots, chats, file lists and secret names (never secret values) | `gdpr/service.ts`, `admin/router.ts` |
| "New chat" doesn't clear the bot chat | Start a fresh chat and refresh the list | `ChatTab.tsx` |
| KojyAI can't guess how to start a Discord or Telegram bot | Suggest `run: python main.py` when a file starts a bot | `detectEntrypoint` in `packages/shared/src/projects/files.ts` |
| Kojy's first message grew to about 7,500 tokens (it was about 5,800) | A test that fails above 6,500 (see step 23) | `toolsets.ts`, `prompt.ts` |
| The audit log doesn't record where a sign-in came from | Record the internet address and browser | the `audit` module |

### Step 9. Bot files always in one place, and one runner at a time
- **Today (files):** unless a setting is filled in, the website and the runner (the part that
  runs bots) each pick their own folder for bot files. Uploaded files then seem to vanish. It
  happened during testing.
- **Today (runner):** two runners can start at once. During testing a leftover one answered
  every message a second time.
- **We'll do:** one default folder for both, and the runner refuses to start if the two
  disagree. Only one runner works at a time; a second one waits and takes over within 30
  seconds if the first stops. The Status page shows which runner is active.
- **Code:** `packages/shared/src/projects/files.ts:20` (`PROJECTS_DIR`, same for `VENVS_DIR`);
  a Redis lock with a heartbeat in `apps/runner/src/boot.ts`.

### Step 10. Back up every bot, not only the database
- **Today:** the nightly backup saves the database only. Every bot's code, its `bot.db`, its
  undo history and its data backups sit on one disk with no copy. If that disk fails, they're
  gone.
- **We'll do:** the same nightly job also saves all bot folders (without the package folders,
  which can be rebuilt), keeps 14 nights, and copies them to cloud storage if you set it up.
- **You'll see:** **Download a backup** on each bot, and **Restore this bot from last night**
  (or any of the last 14 nights).
- **Done when:** a test deletes a bot folder and restores it, including its `bot.db`.
- **Code:** the backup job in `apps/worker/src/processors/index.ts` (today `pg_dump` only).

### Step 11. Clearer errors for web search and installs
- **Today:** Kojy's web search reads one search site's web page, so it breaks whenever that
  page changes. On a server behind a company proxy, package installs fail with a long, unclear
  error.
- **We'll do:** use a search service when a key is set, keep today's method as the backup, and
  say "search is unavailable" when both fail. The Status page tests whether bots can reach the
  package site, and network install errors say *"can't reach PyPI: proxy or certificate
  problem"*.
- **Code:** the web search in `apps/runner/src/agent/codeTools.ts`; the install step in
  `supervisor.ts`.

### Step 12. A safety net for every step after this
- **Today:** the full website tests aren't run automatically on each change, nothing tests
  Kojy end to end without a real AI, and 2 test files are switched off.
- **We'll do:** a small fake AI that plays a script of Kojy's actions (it was built for this
  testing). Every change then automatically runs a full test: sign up → create a bot → Kojy
  edits a file → run it → checks pass. Then one scripted test per Kojy tool (about 65 were
  checked by hand during testing). The 2 switched-off test files are switched back on.
- **Why now:** Stages B–E change a lot of code. This catches anything they break.
- **Code:** `test:e2e` and Playwright in CI; Postgres and Redis services for the
  `work-log-db` and `rate-limiter-lockout` tests; integration tests read `API_PORT` everywhere.

**At the end of Stage A:** every bug from testing is fixed, Crii's music works, Kojy's checks
are honest, and no bot can be lost.

---

# Stage B: Proof

### Step 13. Find every command automatically
- **We'll do:** read each bot's code and list its commands:
  - Discord: slash commands and `!` commands (the fake Discord already lists them);
  - Highrise: chat commands, found in patterns like `msg == "!x"`, `msg.startswith("!x")` and
    command tables;
  - Telegram (after step 33): its command handlers.
- **Why:** the report card, the test room, the `/help` page and the public bot page all use
  this list.
- **Code:** `apps/runner/src/codeintel.py`, `discordtest.py`.

### Step 14. Test every command automatically
- **We'll do:** one simple test per command, made automatically. Discord commands get sample
  options that match their types; Highrise commands are sent as a chat line in the fake room.
  A command passes when it answers without an error.
- **You can:** turn any of these into a real test with the answer you expect.

### Step 15. The report card
- **You'll see:** a **Checks** tab on every bot, and the same card in the chat after every
  Kojy build, upload or import:

```
Crii — checked 2 minutes ago                          [Test all] [Fix with Kojy]
Packages     ✅ 4 installed, no conflicts · ⚠ 1 known security issue (aiohttp)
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

- **Fix with Kojy** gives Kojy all the red lines as one task, and the card re-checks when it
  finishes.
- **Kojy's new rule:** it only says "done" when the card is green, or it explains each red line
  and asks you.
- **The daily check-up** runs the card too, and only bothers you when something went from
  green to red. The card keeps its history ("2 ❌ fixed since yesterday").
- **Done when:** a fresh Crii upload shows exactly the reds above, and your Highrise bot is all
  green with its real command list.
- **Code:** new `apps/runner/src/agent/report.ts`, API `projects.report` /
  `projects.runReport`, web `ChecksTab.tsx` and a chat card; the daily run in `checkup.ts`.

### Step 16. The test room in the browser
- **You'll see:** a **Test room** tab where you use your bot as yourself or as fake users,
  without touching the real room or server.
  - **Highrise:** a chat box, a switch between fake users (amy, bob, a moderator), buttons for
    Join, Leave, Tip 10g and Emote, and a small map of where everyone stands.
  - **Discord:** pick a slash command from a list and fill in its options; replies show as
    cards, with the bot's buttons, menus and forms clickable.
  - **Telegram** (after step 33): a chat with its buttons.
  - Errors appear right in the chat with an **Ask Kojy** button.
- **Save as test:** turns what you just did into a test Kojy re-runs after every change.
- **Replay:** after Kojy fixes something, replay the same session and compare.
- **Done when:** you can run `!daily` and `!balance` on the Economy starter, and `/poll` then
  click a vote in Crii, all in the browser.
- **Code:** `mockRoom.ts` and `discordtest.py` in a mode that stays running and takes events,
  behind a WebSocket like the Shell's. Each session uses a temporary copy of the bot and stops
  after 10 idle minutes.

**At the end of Stage B:** for every bot you can see which commands work, and try them
yourself, before any real user does.

---

# Stage C: A smarter Kojy

Today your AI providers are tried one after another, and the next is used only when the
previous one fails. This stage puts all of them to work.

### Step 17. Answers appear as they're written
- **Today:** you wait, then Kojy's whole answer appears at once.
- **We'll do:** show the words as the AI writes them, like any modern AI chat.
- **Done when:** the first words appear in under 2 seconds on Mistral and Gemini.
- **Code:** `stream: true` in `apps/runner/src/agent/groq.ts`, pieces sent over the existing
  `chat_update` WebSocket, shown in `ChatTab.tsx`. Providers that can't stream work as today.

### Step 18. See which AI answered
- **Today:** the hand-off between your AIs is invisible.
- **You'll see:** a small label on each answer ("Mistral Large"). When Kojy switches: *"Mistral
  hit its limit, Gemini took over."* A new **Settings → AI** page shows each provider with ✅ or
  ❌, a **Test** button, today's use, and how often it hit its limit. Keys stay server secrets
  and are never shown.
- **Code:** the lane is known in `groq.ts`; extend `AiUsage.tsx`.

### Step 19. The right AI for each job
- **We'll do:** split Kojy's work into three jobs:
  - **Think**: plans, hard bugs, the final review. Your strongest model.
  - **Work**: the many small steps (read, edit, test). Your fastest model.
  - **Quick**: titles, summaries, the work log. Your cheapest model.
- **You'll see:** good defaults picked from the models you have, which you can change on the
  AI page by dragging. If a job's AI fails, the next takes over, as today.
- **Why:** better answers where it matters, faster steps, fewer limits hit.
- **Code:** `groq.ts` (lanes), `agent.ts` (which call is which job). `AGENT_LANE_ORDER` stays as
  the server default.

### Step 20. A second AI checks the work
- **You'll see:** under a finished build, *"Reviewed by Gemini: 2 notes"*. Kojy fixes what it
  agrees with and says why it skips the rest.
- **How:** after a build, a **different** provider reads your request, the changes and the
  checklist for that kind of bot (step 24), and lists only real problems. Only when you have
  two or more providers, and only for bigger changes, so small edits stay fast.
- **Done when:** on 20 known-bad changes, the second review catches at least half of what the
  first missed.
- **Code:** reuses the self-review step (`REVIEW_NOTE` in `agent.ts`).

### Step 21. Screenshots and files in the chat
- **Today:** the chat takes only ZIP files.
- **You'll see:** a paperclip, and paste support. Paste a screenshot of a Discord error or a
  Highrise chat, drop a log file or a single `.py` file, and Kojy reads it.
- **How:** images go to an AI that can see (Gemini, OpenAI and Mistral all have such models);
  if none is set up, Kojy says so. Text files are added as text, with a size limit.

### Step 22. A better chat
- Code blocks with a **Copy** button.
- **Edit and resend** your last message; **Try again with another AI**.
- **Quick buttons** under answers: *Run it*, *Test it*, *Show the change*, *Undo*.
- When Kojy proposes a plan, it shows as a **checklist that ticks itself** as Kojy works.
- **Search old chats** for a bot.
- **"What Kojy knows about this bot":** see and correct the notes Kojy keeps, so you fix a
  wrong assumption once.
- An **Explain** button on console errors: two sentences from Kojy, without starting a task.

### Step 23. Smaller, cheaper requests
- **Today:** Kojy's first message is about 7,500 tokens, up from about 5,800.
- **We'll do:** shorter tool descriptions, the fixed part of the prompt first (providers that
  remember repeated beginnings charge less and answer faster), and a test that stops it from
  growing again.
- **Done when:** a simple "hi" is under 6,000 tokens and stays there.
- **Code:** `toolsets.ts`, `prompt.ts`.

### Step 24. Kojy builds better bots
- **A checklist per kind of bot**, used while writing, in Kojy's self-review and by the second
  AI:
  - **Discord:** the settings match what the code reads; mod commands check permissions;
    buttons have their own IDs and survive restarts; errors are shown privately; no slow
    calls inside commands.
  - **Highrise:** whispers handled as well as chat; long messages split; cooldowns; a plan for
    when the bot isn't a moderator; emote IDs from the real emote list.
  - **Telegram:** commands registered; long messages split; no slow calls.
- **Check across files after every edit:** if Kojy calls a function in another file, it must
  exist (step 2's check runs on every edit, not only when asked).
- **No half-built features:** the report card lists tables never used, settings never read,
  and commands in the help text that don't exist. Kojy finishes them or says they're planned.
- **Big guided changes** like "split this 900-line file into cogs": Kojy runs every command's
  test before and after, and undoes everything if the results differ.

### Step 25. Packages that stay working
- **Locked versions:** once a bot has run 10 minutes without crashing, KojyAI saves the exact
  package versions. Restarts use those versions, so a library's new release can't break a
  working bot overnight.
- **Safe updates:** **Update packages** tries the new versions on a copy, runs all the tests,
  and only keeps them if everything stays green.
- **Security:** known security problems in a bot's packages show on the report card, with the
  safe version.
- **Code:** `requirements.lock`, `add_package`, the Code tab.

### Step 26. Help pages that stay true, and ideas
- Kojy keeps the bot's `!help` or `/help` in sync with its real commands.
- An **About** page per bot (what it does, its commands, secrets and data), updated after each
  build and saved as the bot's `README.md`.
- The 💡 **Ideas** button suggests features from what the bot already has: *"economy has no
  shop, but a shop_items table exists: finish it?"*

### Step 27. Import from anywhere
- **Replit:** KojyAI reads how the bot was started there, removes the `keep_alive.py` trick
  (KojyAI keeps bots running anyway), and replaces Replit's database with a small local one.
- **A token written in the code:** one click **Move to Secrets** saves it as a secret and
  changes the code to read it from there.
- **GitHub:** the Git tab already imports. Add **Watch this branch**: pull and restart when it
  changes, but only if the report card stays green.
- **Done when:** the Replit-style test bot imports and runs with no manual edits.

**At the end of Stage C:** Kojy answers faster, sees what you see, uses each of your AIs where
it's strongest, and gets a second opinion before saying it's done.

---

# Stage D: More kinds of bots

### Step 28. A live room panel for Highrise
- **You'll see:** on a running Highrise bot, who's in the room, the live chat, and a **Say as
  bot** box, plus buttons to make the bot emote, move or whisper someone.
- **Spots:** stand somewhere in Highrise and type `!spot stage`. The position is saved, and
  "make `!stage` teleport people there" just works. The website lists your spots.
- **Emotes and outfits:** an emote list with **Copy ID**, and Kojy can change the bot's outfit
  where Highrise's public Web API allows.
- **Done when:** you type in the box and the bot says it in the real room.
- **Code:** `launcher.py` and `presence.ts` already report room activity; add a command channel
  through the launcher (sending input to a bot already exists as `sendInput`).

### Step 29. Nine new Highrise starters, and the radio panel
- Today there are 9 starters. Nine more, each with tests and a green report card on day one:
  1. **DJ / Radio**: `!play`, `!skip`, `!np`, using KojyAI's radio.
  2. **Teleport**: spots, `!tp`, owner-only areas.
  3. **Casino games**: slots, blackjack, coin flip, with points (never real gold).
  4. **VIP gate**: a VIP list and a VIP-only area.
  5. **Follow me**: the bot follows a user around.
  6. **Tip goals**: a goal bar in chat, top tippers, thank-you emotes.
  7. **Quests**: daily tasks with rewards.
  8. **Leveling**: XP for chatting, levels, a leaderboard.
  9. **Giveaway**: join with a command, timed draw, winner announced.
- **Radio panel:** KojyAI's radio works today, but nothing on the website or in Kojy mentions
  it. Add a panel with the room link and a **Copy** button, what's playing, the queue, and a
  3-step "put it in your room" guide, plus a Kojy tool that connects any bot to it.
- **Code:** `packages/shared/templates/`; the radio routes (`/radio/<id>.pls`, `stream.mp3`,
  `now`, request/skip/clear) and `KOJY_RADIO_TOKEN`.

### Step 30. Room stats, and one bot in many rooms
- **Room stats** on the bot page: visitors per hour, busiest times, top chatters, tips over
  time, most-used commands. Built from activity the launcher already reports.
- **Copy to another room:** the same code runs as a second bot in another room, with its own
  secrets. Changes can go to all copies at once.

### Step 31. Eight Discord starters
- Today there are none. Eight, with step 24's checklist built in and a green report card on
  day one: **moderation** (warn, kick, ban, timeout, with permission checks and a log
  channel), **economy**, **tickets** (private channels, a separate staff role), **leveling**,
  **welcome and auto-role**, **polls and suggestions**, **reaction roles**, and **music**.

### Step 32. Discord tools
- **Invite button:** builds your bot's invite link with exactly the permissions its code uses
  (kick, ban, manage roles…), and lists which special settings to turn on in Discord's
  Developer Portal.
- **Command sync status:** whether commands are on one server or everywhere, when they last
  updated, and **Update on my test server now**.
- **Discord stats:** servers, members, commands used per day, errors per command, slowest
  commands. Today only Highrise bots report activity.
- **Music that works:** step 1 makes the music library load; add an optional music server that
  music bots connect to automatically. You choose what it plays.
- **Code:** `agent/discord.ts` (it already checks the token, settings and server with real
  Discord); discord.py hooks in `launcher.py`; an optional Lavalink service in Docker Compose.

### Step 33. Telegram bots
- **Today:** Kojy's tools mention Telegram, but there's no starter and no way to test one.
- **We'll do:** a Telegram starter (commands, buttons, group moderation basics) and a fake
  Telegram for tests, like the fake Discord. They also show in the report card and test room.

### Step 34. Node.js bots, and more hosting options
- **Node.js:** today only Python bots run. A bot with a `package.json` gets its packages
  installed and its start script run, with the same restarts, logs, secrets, safety and
  backups as Python bots. Plus a discord.js starter.
- **Choose the Python version** (3.11, 3.12 or 3.13) per bot. Today every bot uses one.
- **A web address per bot:** bots that serve a web page or receive webhooks get an address,
  with an optional password. This replaces the Replit `keep_alive` habit with something useful.
- **Scheduled jobs:** "run `report.py` every day at 09:00", with logs and alerts like a bot.
- **Done when:** the discord.js test bot installs, runs, and restarts after a crash.

**At the end of Stage D:** Highrise bots get real live tools, Discord bots are as well
supported as Highrise ones, and Telegram and Node.js bots work.

---

# Stage E: A finished product

### Step 35. Limits for each bot
- **Today:** bots have no memory or CPU limit, so one runaway bot can slow down every other bot
  on the server.
- **We'll do:** a memory limit per bot (512 MB by default, changeable), a fair share of CPU,
  and a disk warning.
- **You'll see:** a live memory and CPU graph on the bot page, and *"using 480 MB of 512 MB"*
  before anything is stopped. Running out of memory becomes a problem report that Kojy
  explains.

### Step 36. Alerts that reach you
- **Today:** alerts only show inside the website, so you find out a bot is down when you next
  open it.
- **We'll do:** per-bot alerts by email, a Discord message, a Telegram message, or a phone
  notification (step 40), when a bot keeps crashing, is down for a while, runs out of memory,
  has a secret stop working, or the daily check goes from green to red. One message per
  problem, not one per crash, with quiet hours.
- **Weekly report** (optional): each bot's uptime, top commands, problems Kojy fixed, and one
  idea.
- **Done when:** a bot that stops is reported to you within 2 minutes.

### Step 37. Safe updates and automatic rollback
- **Try before going live:** run a new version on a second token or a test room for a few
  minutes. If the report card is green, swap it in with one click.
- **Automatic rollback:** if a new version keeps crashing in its first 5 minutes, KojyAI goes
  back to the last version that ran fine and tells you what happened. (Kojy's automatic fixes
  already undo themselves when they fail; this covers every change.)
- **Updating KojyAI itself** restarts bots one at a time with a notice, not all at once.
- **Uptime and history:** 30-day uptime per bot, a timeline of problems and fixes, and
  searchable logs you can download.
- **Tidy disk:** package folders of deleted bots are removed, and the Status page warns at 80%
  full.
- **Code:** the last working version is already saved (`saveKnownGood`); problems already
  recorded in `incidents.ts`.

### Step 38. The first five minutes
- **A real idea box** on the home page. Today it's only an animation. What you type is kept
  through sign-up and becomes your first bot.
- **Signed in right after** sign-up (today you sign in a second time).
- **ZIP upload and drag-and-drop on the New bot page** (today it's hidden in Settings after the
  bot exists).
- **A starter gallery** with a picture, the commands and a short description of each starter,
  filtered by Highrise, Discord and Telegram.
- **A 3-step tour** the first time you open a bot: chat with Kojy, Run, Checks.

### Step 39. The bot page and your account
- **Run without the needed secrets** opens the secrets form, instead of a crash loop.
- **Install errors** show in the console. Today the console says "No output yet" and only a
  short status line mentions the error.
- **Versions:** a timeline of every change (Kojy's, yours, uploads, GitHub), compare any two,
  restore any one.
- **Search everything** with Ctrl+K (bots, files, commands, chats) and keyboard shortcuts for
  run, stop and new chat.
- **Dark mode**, light mode, or follow your device. Today there's only light.
- **Settings → Account** can change your name, display name, email and timezone (today it's
  read-only), and **Delete my account**, after downloading your data.

### Step 40. Teams, public pages, and a phone app
- **Invite people** by email as Owner, Editor (can use Kojy and edit code) or Viewer (logs and
  status), per bot, with a feed of who changed what. The database already has a team members
  table, but nothing lets you invite anyone.
- **Public bot pages** (optional): your bot's name, description, commands, live status and,
  for Discord, the invite button. Something to share with your community.
- **Install KojyAI on your phone's home screen**, with phone notifications for alerts. The
  phone layout is already good.
- **Clean menus:** the unfinished sample pages (Intelligence, Marketplace, Simulation, and the
  sample parts of Security) leave the menu, and every page looks like the bot page.

### Step 41. Security
- **Two-step sign-in** with an authenticator app, and 10 recovery codes. Optional; the server
  owner can require it for admins.
- **Signed-in devices:** see every device signed in to your account, and sign any of them out.
- **Token scanner:** every upload, Kojy edit and GitHub commit is checked for Discord tokens,
  Highrise tokens and AI keys. Commits with one are blocked, and you get **Move to Secrets**
  (step 27). If a token ever showed up in a log, you get a reminder to replace it.
- **Fair use** (for shared servers): optional daily limits on Kojy per user, and an admin view
  of who used what.
- **No technical details in errors:** a test that error messages never show code paths.
- **Audit log:** filter by person, bot and action (with the address added in step 8).
- **Code:** the `sessions` table already exists for the device list.

### Step 42. Cleaner, faster code
- **Fewer warnings:** 1,084 code warnings today. The count can't go up, and each stage removes a
  quarter of what's left.
- **Split the two biggest files** (`agent.ts`, 1,592 lines; `tools.ts`, 1,092 lines) into smaller
  ones by area, with tests first and no change in behaviour.
- **Faster pages:** load the code editor, admin pages and charts only when you open them, so
  the website opens faster on phones.
- **One-command setup** for developers: database, Redis, an owner account and the fake AI.
- **Docs that match the code:** `docs/Home.md` says the database is MySQL (it's Postgres), and
  the README's download command points to another repository.
- **Remove old code** after checking nothing uses it: the composer, delegation, simulation,
  intelligence and marketplace parts, their background jobs, and the old JavaScript bot
  engine. Less code to secure and understand.
- **Speed checks** on every change: time to Kojy's first word, page load on a slow phone, and
  bot start time.

**At the end of Stage E:** you hear about problems right away, bad updates undo themselves,
your account is safer, and the website feels complete.

---

## How we'll know it worked

| Measure | Today | Target |
|---|---|---|
| Kojy builds that end with a green report card | not measured | 80% |
| Commands with at least one passing test, per bot | not measured | 90% |
| Time to Kojy's first word | whole answer at once | under 2 seconds |
| Bots that can be restored after a disk failure | none (database only) | all |
| Time until you know a bot is down | when you next open the website | under 2 minutes |
| Starter bots | 9, all Highrise | 18 Highrise, 8 Discord, Telegram, discord.js |
| Code warnings | 1,084 | under 300 |
| Kojy tools tested automatically | checked by hand | all |
| Size of a simple "hi" request | about 7,500 tokens | under 6,000 |

---

## Appendix: every problem found, and the step that fixes it

| # | Problem | Found by | Step |
|---|---|---|---|
| 1 | Highrise package in every bot breaks newer libraries (wavelink) | Crii | 1 |
| 2 | `check_code` misses calls to functions that don't exist | Crii | 2 |
| 3 | Fake Discord: hybrid commands, cog failures, Client bots | Developer test | 3 |
| 4 | No check for `message_content`, shared button IDs, permission checks | Crii | 4 |
| 5 | Unquoted `pip install x>=1` writes a file; `.rustup` in bot folders | Crii, developer test | 5 |
| 6 | Shell refuses without the sandbox, Kojy's commands don't | Developer test | 6 |
| 7 | Sign-in lock also blocks reset; anyone can repeat it; reveals accounts | Developer test | 7 |
| 8 | Starter bots don't split long lines | Developer test | 8 |
| 9 | Lint/metrics on broken files, log wording, start point check, `:N` address, to-do error, undo count | Developer test | 8 |
| 10 | Data download and admin stats skip Python bots | Developer test | 8 |
| 11 | "New chat" doesn't clear; no start-point guess for Discord/Telegram bots | User test | 8 |
| 12 | Kojy's first message grew to about 7,500 tokens | User test | 8, 23 |
| 13 | Audit log has no address | Developer test | 8, 41 |
| 14 | Website and runner can use different bot folders; files "vanish" | Developer test | 9 |
| 15 | Two runners can run at once; Kojy answers twice | Developer test | 9 |
| 16 | Web search depends on one site's page layout | Code review | 11 |
| 17 | Installs behind a proxy fail with an unclear error | Developer test | 11 |
| 18 | Home page idea box isn't real; second sign-in after sign-up | User test | 38 |
| 19 | ZIP upload hidden; Run without secrets; console hides install errors | User test | 38, 39 |
| 20 | The radio has no page and Kojy doesn't know it | Developer test | 29 |
| 21 | Unfinished sample pages | User test | 40 |
| 22 | Nightly backup is the database only; bot code and `bot.db` have no copy | Code review | 10 |
| 23 | No alerts outside the website | Code review | 36 |
| 24 | No memory or CPU limit per bot | Code review | 35 |
| 25 | Kojy's answers aren't streamed | Code review | 17 |
| 26 | The chat only takes ZIPs | Code review | 21 |
| 27 | AI providers only back each other up; no second opinion; switches are invisible | Code review | 18–20 |
| 28 | No Discord starters, no Discord stats | Code review | 31, 32 |
| 29 | Telegram mentioned, but no starter or test | Code review | 33 |
| 30 | Node.js bots can't run | Code review | 34 |
| 31 | No dark mode, no account editing, no way to invite people | User test, code review | 39, 40 |
| 32 | No two-step sign-in, no list of signed-in devices | Code review | 41 |
| 33 | Full website tests not run on each change; 2 test files switched off | Developer test | 12 |
| 34 | 1,084 code warnings; two files over 1,000 lines; slow first page load | Developer test | 42 |
| 35 | Docs say MySQL; README points to another repository | Code review | 42 |
