# KojyAI

A website for building, running and managing bots for the game
[Highrise](https://highrise.game). Everything happens in **Bot Studio**: your
bots, a chat with **Kojy** (an AI that writes, tests, fixes and runs them),
and live logs, code, data and secrets side by side.

Bots are real Python bots on the official `highrise-bot-sdk` — upload one
(e.g. from Replit), import one from GitHub, describe a new one, or start from
9 ready-made bots. Each bot has a **Shell** (a real terminal in its folder,
with git, pip and Python) and a **Git** panel (connect GitHub, pull, commit &
push, history); Kojy can use both (`run_command`, `git`). Not only Highrise:
a bot whose entrypoint is a start command (`run: python main.py`) can be any
long-running program, e.g. a Discord or Telegram bot, with the same Run/Stop,
console, crash restarts and secrets.
Kojy can also **see and show**: it looks at pictures you send (even older ones), finds and
downloads real photos, opens your site in a real browser (screenshots, phone and desktop, with
checks for broken images, unreadable text and sideways scrolling), records a walk-through, renders
frame-exact 1080p videos from code, and searches GitHub for similar projects and skills to learn
from. Screenshots and videos appear right in the chat. Needs Chromium + ffmpeg (both in the
Docker images); optional keys are in `.env.example`.
Status of each part: [docs/ROADMAP.md](docs/ROADMAP.md).
Security (sandbox, firewall, accounts, abuse) and the pre-launch pen-test checklist: [docs/SECURITY.md](docs/SECURITY.md).

## Run it on a server

The supported setup is one Linux server with Docker — for example Oracle
Cloud's free Arm VM. Step-by-step guide: **[docs/DEPLOY_ORACLE.md](docs/DEPLOY_ORACLE.md)**. On Railway instead: **[docs/DEPLOY_RAILWAY.md](docs/DEPLOY_RAILWAY.md)**.

Short version:

```bash
git clone https://github.com/12zapolapo-pixel/kojy-Ai.git && cd kojy-Ai
./scripts/setup-env.sh          # creates .env with fresh secrets
docker compose up -d --build    # website, API, worker, runner, Postgres, Redis
```

## What's inside

```
apps/
  web/      React + Vite website
  api/      Hono + tRPC API, WebSocket gateway, bot runtime
  worker/   BullMQ background jobs (emails, analytics, backups, AI runs)
  runner/   Runs uploaded Python Highrise bots (Python 3.11 + highrise-bot-sdk), one process each
packages/
  db/       Postgres schema (Drizzle) + migrations — shared by api and worker
  shared/   Types, events, permissions, AI provider, crypto
  engine/   Highrise client, bot script sandbox, AI pipelines, personality/memory
  security/ billing/ analytics/ ui/ contracts/
infra/      Caddyfile (web front door: static site + /api and /ws proxy)
scripts/    setup-env.sh, build-server.mjs (service bundler)
tests/      unit, security, chaos, invariants, integration, e2e
```

How the pieces connect in production:

```
browser ──► web (Caddy: HTTPS, website) ──/api, /ws──► api ──► Postgres (+pgvector)
                                                        │  └──► Redis ◄── worker
                                                        └──► Highrise (bots)
```

## Develop locally

Needs Node 22.13+, pnpm 9, and Docker (for Postgres and Redis) or your own
Postgres 16 with pgvector and Redis 7. Python 3.11 runs the bots.

```bash
pnpm dev:setup    # checks tools, installs, writes .env, starts Postgres + Redis
pnpm dev          # website :5173, API :3001, worker and runner
```

Add an AI key to `.env` (`GROQ_API_KEY`, or Gemini, Mistral, OpenAI…) so Kojy
can write code. The first account you make is the server's owner. Each app
can also be started on its own, e.g. `pnpm --filter @kojyai/api dev`.

Checks (the same ones CI runs):

```bash
pnpm typecheck
pnpm test                # unit tests
pnpm build               # api, worker and web
pnpm test:integration    # needs a running API + Postgres + Redis
```

Changing the database: edit `packages/db/src/schema.ts`, then
`pnpm db:generate` writes a new migration into `packages/db/migrations`.
The API applies pending migrations when it starts.

## Settings

Every setting is documented in [.env.example](.env.example). The required
ones are `FRONTEND_URL`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`,
`ENCRYPTION_KEY` and one AI key (`GROQ_API_KEY` — free at
<https://console.groq.com/keys>). Billing is off by default
(`BILLING_DISABLED=true`): every feature is free and unlocked.
