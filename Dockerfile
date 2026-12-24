# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
# KojyAI — one Dockerfile, three images (pick one with --target):
#
#   api     Node API + bot runtime            docker build --target api .
#   worker  Background jobs (+ pg_dump)        docker build --target worker .
#   runner  Hosts Python Highrise bots (3.11)  docker build --target runner .
#   web     Caddy serving the website and proxying /api and /ws to the API
#
# Works on x86-64 and ARM64 (Oracle Cloud's free Ampere VMs). Everything is
# built once in the `build` stage; each runtime image only gets its own
# bundle plus a production-only node_modules (`pnpm deploy --prod`).
# ─────────────────────────────────────────────────────────────────────────────

ARG NODE_IMAGE=node:22-bookworm-slim

# ── build ─────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
# python3/make/g++: isolated-vm (the JS script sandbox) is a native addon
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /src

# Manifests first so the dependency layer is cached across source changes.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json        apps/api/
COPY apps/worker/package.json     apps/worker/
COPY apps/runner/package.json     apps/runner/
COPY apps/web/package.json        apps/web/
COPY packages/analytics/package.json  packages/analytics/
COPY packages/billing/package.json    packages/billing/
COPY packages/contracts/package.json  packages/contracts/
COPY packages/db/package.json         packages/db/
COPY packages/engine/package.json     packages/engine/
COPY packages/security/package.json   packages/security/
COPY packages/shared/package.json     packages/shared/
COPY packages/ui/package.json         packages/ui/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build \
 # The website's source maps hold its whole source code: never shipped with it.
 && find apps/web/dist -name '*.map' -delete

# Standalone, production-only installs for each Node service.
RUN pnpm --filter @kojyai/api deploy --prod /out/api \
 && pnpm --filter @kojyai/worker deploy --prod /out/worker \
 && pnpm --filter @kojyai/runner deploy --prod /out/runner \
 && rm -rf /out/api/src /out/worker/src /out/runner/src

# ── api ───────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production \
    API_PORT=3001 \
    SQLITE_DIR=/app/data/sqlite \
    BACKUP_DIR=/app/backups
WORKDIR /app
COPY --from=build --chown=node:node /out/api ./
# /app/backups: each bot's nightly copies, listed and restored from its page.
RUN mkdir -p /app/data/sqlite /app/projects /app/backups && chown -R node:node /app/data /app/projects /app/backups
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The memory cap: a leak restarts this service instead of taking the whole server down with it.
CMD ["node", "--enable-source-maps", "--no-node-snapshot", "--max-old-space-size=640", "dist/boot.js"]

# ── worker ────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS worker
# pg_dump must be at least as new as the server (Postgres 16) — Debian's own
# is 15, so take it from the official PostgreSQL apt repository.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && apt-get purge -y curl && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    SQLITE_DIR=/app/data/sqlite \
    BACKUP_DIR=/app/backups \
    PROJECTS_DIR=/app/projects
WORKDIR /app
COPY --from=build --chown=node:node /out/worker ./
# /app/projects: the nightly backup copies every bot's folder from it.
RUN mkdir -p /app/data/sqlite /app/backups /app/projects && chown -R node:node /app/data /app/backups /app/projects
USER node
# The memory cap: a leak restarts this service instead of taking the whole server down with it.
CMD ["node", "--enable-source-maps", "--no-node-snapshot", "--max-old-space-size=448", "dist/boot.js"]

# ── web ───────────────────────────────────────────────────────────────────────
# ── runner ────────────────────────────────────────────────────────────────────
# Bookworm's python3 is 3.11 — the version highrise-bot-sdk 25.x needs. The
# compiler is for bot requirements without a wheel for this CPU (pendulum 2.x
# on ARM, for example).
FROM ${NODE_IMAGE} AS runner
# git, less, nano and procps are for the owner's shell and the Git panel
# (apps/runner/src/terminal.ts, git.ts).
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv python3-dev python3-pyflakes build-essential ca-certificates acl libcap2-bin iptables git less nano procps ffmpeg libopus0 chromium fonts-liberation fonts-noto-color-emoji fonts-inter \
 && (apt-get install -y --no-install-recommends setpriv || true) \
 && rm -rf /var/lib/apt/lists/*
# ruff (Kojy's check_code, lint_code, format_code) and mypy (type_check), pinned, in their own small environment.
RUN python3 -m venv /opt/kojy-tools && /opt/kojy-tools/bin/pip install --no-cache-dir ruff==0.8.4 mypy==1.13.0 \
 && ln -s /opt/kojy-tools/bin/ruff /usr/local/bin/ruff && ln -s /opt/kojy-tools/bin/mypy /usr/local/bin/mypy
# Step 34: Python 3.12 and 3.13 for bots that choose them in Settings (standalone builds, via uv).
ARG EXTRA_PYTHONS="3.12 3.13"
RUN /opt/kojy-tools/bin/pip install --no-cache-dir uv==0.13.15 \
 && UV_PYTHON_INSTALL_DIR=/opt/pythons /opt/kojy-tools/bin/uv python install $EXTRA_PYTHONS \
 && for v in $EXTRA_PYTHONS; do ln -sf "$(ls -d /opt/pythons/cpython-$v.*/bin/python$v | head -1)" /usr/local/bin/python$v; done \
 && chmod -R a+rX /opt/pythons && /opt/kojy-tools/bin/pip uninstall -y uv
# V-01 bot sandbox: each project's Python code runs as its own user (see
# apps/runner/src/sandbox.ts). The helper is setpriv with only the two
# capabilities needed to switch user, executable by the "node" group alone —
# bot users aren't in it, so they can't use it to switch back.
RUN test -x /usr/bin/setpriv \
 && install -d -m 0755 /usr/local/libexec \
 && install -o root -g node -m 0750 /usr/bin/setpriv /usr/local/libexec/kojy-setpriv \
 && setcap cap_setuid,cap_setgid+ep /usr/local/libexec/kojy-setpriv
# S0 egress firewall (apps/runner/src/egress.ts): a copy of iptables the "node"
# group alone can run, with only the network-admin capabilities. Needs the
# container started with NET_ADMIN (docker-compose.yml has cap_add); without it
# the runner says "egress firewall off" on the Status page.
RUN install -d -o root -g node -m 0750 /usr/local/libexec/kojy-net \
 && install -o root -g node -m 0750 "$(readlink -f /usr/sbin/iptables-nft)" /usr/local/libexec/kojy-net/iptables \
 && ln /usr/local/libexec/kojy-net/iptables /usr/local/libexec/kojy-net/ip6tables \
 && setcap cap_net_admin,cap_net_raw+ep /usr/local/libexec/kojy-net/iptables
# Kojy's browser (screenshots, page checks, video frames): the system Chromium (also on ARM).
ENV KOJY_CHROMIUM=/usr/bin/chromium \
    NODE_ENV=production \
    PROJECTS_DIR=/app/projects \
    VENVS_DIR=/app/venvs \
    PYTHON_BIN=python3
WORKDIR /app
COPY --from=build --chown=node:node /out/runner ./
RUN mkdir -p /app/projects /app/venvs && chown -R node:node /app/projects /app/venvs
USER node
# The memory cap: a leak restarts this service instead of taking the whole server down with it.
CMD ["node", "--enable-source-maps", "--max-old-space-size=640", "dist/boot.js"]

# ── web ───────────────────────────────────────────────────────────────────────
FROM caddy:2-alpine AS web
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/apps/web/dist /srv
# Link previews need the picture's full address; Caddy fills in the site's own (templates).
RUN sed -i 's|content="/og.png"|content="{{placeholder "http.request.scheme"}}://{{.Host}}/og.png"|' /srv/index.html \
 && grep -q 'http.request.scheme' /srv/index.html

# ── allinone (Railway) ────────────────────────────────────────────────────────
# Website + API + worker + Python runner in ONE container, for hosts where a
# disk can only be attached to one service (Railway). Postgres and Redis come
# from the host. Last stage on purpose: `docker build .` without --target
# builds this. Started by scripts/allinone.mjs; see docs/DEPLOY_RAILWAY.md.
FROM ${NODE_IMAGE} AS allinone
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates python3 python3-venv python3-dev python3-pyflakes build-essential acl libcap2-bin iptables git less nano procps ffmpeg libopus0 chromium fonts-liberation fonts-noto-color-emoji fonts-inter \
 && (apt-get install -y --no-install-recommends setpriv || true) \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 # 17 can back up both Postgres 16 and 17 servers.
 && apt-get install -y --no-install-recommends postgresql-client-17 \
 && rm -rf /var/lib/apt/lists/*
# ruff (Kojy's check_code, lint_code, format_code) and mypy (type_check), pinned, in their own small environment.
RUN python3 -m venv /opt/kojy-tools && /opt/kojy-tools/bin/pip install --no-cache-dir ruff==0.8.4 mypy==1.13.0 \
 && ln -s /opt/kojy-tools/bin/ruff /usr/local/bin/ruff && ln -s /opt/kojy-tools/bin/mypy /usr/local/bin/mypy
# Step 34: Python 3.12 and 3.13 for bots that choose them in Settings (standalone builds, via uv).
ARG EXTRA_PYTHONS="3.12 3.13"
RUN /opt/kojy-tools/bin/pip install --no-cache-dir uv==0.13.15 \
 && UV_PYTHON_INSTALL_DIR=/opt/pythons /opt/kojy-tools/bin/uv python install $EXTRA_PYTHONS \
 && for v in $EXTRA_PYTHONS; do ln -sf "$(ls -d /opt/pythons/cpython-$v.*/bin/python$v | head -1)" /usr/local/bin/python$v; done \
 && chmod -R a+rX /opt/pythons && /opt/kojy-tools/bin/pip uninstall -y uv
COPY --from=caddy:2 /usr/bin/caddy /usr/bin/caddy
# V-01 bot sandbox: each project's Python code runs as its own user (see
# apps/runner/src/sandbox.ts). The helper is setpriv with only the two
# capabilities needed to switch user, executable by the "node" group alone —
# bot users aren't in it, so they can't use it to switch back.
RUN test -x /usr/bin/setpriv \
 && install -d -m 0755 /usr/local/libexec \
 && install -o root -g node -m 0750 /usr/bin/setpriv /usr/local/libexec/kojy-setpriv \
 && setcap cap_setuid,cap_setgid+ep /usr/local/libexec/kojy-setpriv
# S0 egress firewall (apps/runner/src/egress.ts): a copy of iptables the "node"
# group alone can run, with only the network-admin capabilities. Needs the
# container started with NET_ADMIN (docker-compose.yml has cap_add); without it
# the runner says "egress firewall off" on the Status page.
RUN install -d -o root -g node -m 0750 /usr/local/libexec/kojy-net \
 && install -o root -g node -m 0750 "$(readlink -f /usr/sbin/iptables-nft)" /usr/local/libexec/kojy-net/iptables \
 && ln /usr/local/libexec/kojy-net/iptables /usr/local/libexec/kojy-net/ip6tables \
 && setcap cap_net_admin,cap_net_raw+ep /usr/local/libexec/kojy-net/iptables
ENV NODE_ENV=production \
    DATA_DIR=/data \
    API_PORT=3001 \
    PYTHON_BIN=python3 \
    TRUSTED_PROXY_IPS=127.0.0.1
WORKDIR /app
COPY --from=build /out/api    ./api
COPY --from=build /out/worker ./worker
COPY --from=build /out/runner ./runner
COPY --from=build /src/apps/web/dist /srv
COPY infra/Caddyfile.railway /etc/caddy/Caddyfile
COPY scripts/allinone.mjs ./allinone.mjs
# Starts as root only to fix the mounted disk's owner, then runs every
# service as the unprivileged "node" user.
CMD ["node", "allinone.mjs"]
