#!/usr/bin/env bash
# Step 42: everything needed to run KojyAI from source, in one command.
#   pnpm dev:setup          # check tools, install, make .env, start the databases
#   pnpm dev:setup --run    # ...then start the website, API, worker and runner
# Safe to re-run: it never overwrites an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$1"; exit 1; }

echo "Checking tools"
command -v node >/dev/null || die "Node.js 22.13 or newer is needed: https://nodejs.org"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || die "Node.js $(node -v) is too old: 22.13 or newer is needed."
ok "Node.js $(node -v)"
command -v pnpm >/dev/null || die "pnpm is needed: corepack enable && corepack prepare pnpm@9 --activate"
ok "pnpm $(pnpm -v)"
PY=""
for p in python3.11 python3; do command -v "$p" >/dev/null && PY="$p" && break; done
if [[ -n "$PY" ]]; then ok "Python ($("$PY" --version 2>&1)) for running bots"; else warn "No python3: bots won't run until Python 3.11 is installed."; fi

echo "Installing packages"
pnpm install --frozen-lockfile >/dev/null && ok "Installed"

if [[ ! -f .env ]]; then
  echo "Making .env (development values and fresh secrets)"
  cp .env.example .env
  set_env() { if grep -q "^$1=" .env; then sed -i.bak "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
  set_env JWT_SECRET "$(openssl rand -hex 32)"
  set_env ENCRYPTION_KEY "$(openssl rand -hex 32)"
  set_env POSTGRES_PASSWORD kojyai-dev
  set_env REDIS_PASSWORD kojyai-dev
  set_env DATABASE_URL "postgres://kojyai:kojyai-dev@localhost:5432/kojyai"
  set_env REDIS_URL "redis://:kojyai-dev@localhost:6379"
  set_env FRONTEND_URL "http://localhost:5173"
  set_env SIGNUPS open
  [[ -n "$PY" ]] && set_env PYTHON_BIN "$(command -v "$PY")"
  rm -f .env.bak
  ok "Wrote .env. Add an AI key (GROQ_API_KEY, or another provider) so Kojy can write code."
else
  ok ".env already exists (left as it is)"
fi

echo "Starting Postgres and Redis"
if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
  docker compose -f docker-compose.dev.yml up -d --wait >/dev/null && ok "Postgres on :5432, Redis on :6379 (docker-compose.dev.yml)"
else
  warn "Docker isn't running: start your own Postgres 16 (with pgvector) and Redis 7, and set DATABASE_URL and REDIS_URL in .env."
fi

echo
if [[ "${1:-}" == "--run" ]]; then
  echo "Starting everything (Ctrl+C stops it). The website: http://localhost:5173"
  exec pnpm dev
fi
echo "Ready. Start everything with:  pnpm dev     then open http://localhost:5173"
echo "The first account you make is the server's owner."
