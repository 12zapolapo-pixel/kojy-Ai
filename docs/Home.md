# KojyAI — Project Vault

This is the living documentation vault for **KojyAI**, the Highrise AI bot orchestration platform. Open it in [Obsidian](https://obsidian.md/) (free) to get full graph view, backlinks, and search.

---

## 🗺️ Map of Content

### Architecture
- [[architecture/Database Architecture|Database Architecture]] — Postgres (+pgvector) + Redis + SQLite emote cache
- [[architecture/Real-time Layer|Real-time Layer]] — WebSocket gateway, Redis pub/sub, BullMQ
- [[architecture/Bot Runtime|Bot Runtime]] — HighriseClient, ReactiveEngine, AIProvider
- [[architecture/Delegation Agent|Delegation Agent]] — per-user AI agent system

### Bug Log
- [[bugs/Session Bug Log|Session Bug Log — Full fixes from v3 QA session]]
- [[bugs/Security Findings|Security Findings — Audit results]]

### Roadmap
- [[ROADMAP|Product Roadmap]]
- [[DEPLOY_ORACLE|Deploy on Oracle Cloud]]

---

## 🏗️ Stack at a Glance

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React + Vite + Tailwind | Bot Studio, settings, public bot pages |
| API | Hono + tRPC + Drizzle | Business logic, REST and WebSocket server |
| Runner | Node + Python 3.11 | Runs each bot as its own process; Kojy (the coding AI) |
| Worker | BullMQ | Background jobs: email, backups, analytics |
| PostgreSQL 16 + pgvector | Drizzle ORM | All data: users, teams, bots, chats, alerts, memory |
| SQLite (node:sqlite) | Raw SQL | Highrise emote catalog cache |
| Redis 7 | ioredis | Job queues, pub/sub, rate limits, live status |

---

#kojyai #map-of-content
