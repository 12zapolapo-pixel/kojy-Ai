# KojyAI security

What protects the platform, stage by stage, and what to check before launch.
For the bot sandbox and firewall in detail, see
[SECURITY_RUNNER.md](SECURITY_RUNNER.md).

## S0: bots are isolated from each other and from the platform

- Every bot runs as its own Linux user. It can't read other bots' folders or
  the runner's secrets.
- A network firewall (iptables, matched by user) blocks every bot from
  Postgres, Redis, the API, the cloud metadata address and private networks.
  `RUNNER_EGRESS=allowlist` limits bots to named hosts only.
- Per-bot caps: processes, open files, file size, folder size, lower CPU
  priority, memory (the supervisor), and an alert on sustained CPU.
- Standing test: `tests/security/sandbox-isolation.test.ts` runs as root in CI.

## S1: website, transport and accounts

- **Server status:** the details are admin-only (`system.status`); everyone
  else sees only up/down (`system.health`).
- **Headers:**
  - Caddy sets CSP, HSTS, `frame-ancestors 'none'`/`X-Frame-Options`,
    `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy`.
  - The API sets its own (and HSTS in production).
- **Cookies and CSRF:** sign-in is a Bearer token, never a cookie, so other
  sites can't make signed-in requests. A test checks that a session token sent
  as a cookie is refused.
- **CORS:** an explicit list (`FRONTEND_URL` plus `CORS_ORIGINS`), never `*`.
  The live-update socket uses the same list.
- **Rate limits and lockout:**
  - Sign-in: per address, plus slow-downs per account and address.
  - Sign-up, password reset (per address and overall) and reset codes.
  - Every API call: 300 a minute signed in, 30 anonymous.
  - Kojy messages: fair-use limits.
- **Two-step sign-in:** authenticator app plus recovery codes.
- **Passwords:**
  - New passwords need 12+ characters.
  - Common passwords (also with digits or symbols added), repeats, keyboard
    runs and the account's own email name or username are refused.
  - Existing passwords keep working.

## S2: one account can't reach another's things

- Every procedure loads what it acts on through the caller's team
  (`loadProject` and the like). Team roles limit what teammates can do.
- **Cross-account sweep:** `tests/e2e/security.test.ts`.
  - Account B calls every procedure in the API with account A's ids.
  - None of A's unique markers may appear in any answer.
  - A's bot, file, secret, memories and account must be unchanged.
  - New procedures are swept automatically.
- **Secrets:**
  - Secrets are encrypted at rest and never returned to the browser.
  - The token scanner refuses to save or push code with tokens in it.
  - The data export holds secret names only, with no password hashes or
    two-step secrets (tested).

## S3: bots' public web addresses (/b/<id>/)

- Bot pages are sandboxed: `Content-Security-Policy: sandbox …`.
  - The browser gives them an opaque origin, so a bot's page can't read the
    website's sign-in token or script website windows it opens.
  - Bot cookies are kept to the bot's own path.
  - The bot can't send CSP, CORS, HSTS or frame headers of its own.
- Rate limits per visitor (`BOT_WEB_PER_IP_PER_MIN`, 600) and per bot
  (`BOT_WEB_PER_BOT_PER_MIN`, 3000), using the real client address.
  Request bodies are capped at 2 MB, with a 30 s timeout.
- Errors are generic: no addresses, ports or bot output.
- The bot's server runs inside its sandbox and firewall. The test room's fake
  Discord is opened only to the bot being tested, only while the test runs.
- Inbound webhooks:
  - The platform's own (Stripe) are signature-checked.
  - Kojy writes bots' webhook handlers to check Telegram, Discord, Stripe and
    GitHub signatures and to refuse unsigned requests.

## S4: agent safety and abuse

- **Kojy's limits are enforced in code, not only in its instructions:**
  - Automatic fixes can't delete files, run shell commands, use git, ask for
    secrets or stop the bot.
  - Console and tool output is marked untrusted.
- **Pushing to GitHub** (the one action that sends code outside KojyAI) needs
  the owner's own recent message asking for it. Text Kojy read in logs or
  files doesn't count.
- **Undo:** every change is snapshotted first.
- **Abuse:**
  - Bots whose files look like crypto miners aren't started. The admins get an
    alert and an audit entry.
  - Admins can take a bot down (Admin → Safety). It stops and can't be started
    by its owner or Kojy until restored.
  - Suspending an account stops its bots and signs it out.
  - Per-account limits on running bots and Kojy messages.
- **Alerts and the Safety log** (Admin → Safety):
  - Bots hitting the firewall.
  - Miner bots.
  - Sign-in attacks (high-severity events reach the admins at most hourly).
  - Takedowns.
  - Sustained hot CPU and disk-full stops.

## Before launch: pen-test checklist

Do this on a staging copy with real settings (HTTPS, Docker, `NET_ADMIN`).
Fix anything found before opening sign-ups.

1. **Sandbox escape.** From a bot's Shell and from bot code:
   - Read `/proc/1/environ` and other bots' folders.
   - `sudo`/setuid binaries.
   - Fork bombs, filling the disk, huge files.
2. **Network.**
   - From a bot, reach Postgres, Redis, the API (by service name and IP),
     `169.254.169.254`, the Docker host gateway, IPv6 and DNS rebinding.
   - Confirm the Status page says the firewall is on.
3. **Accounts.**
   - Brute force (rate limits, slow-downs).
   - Reset-code guessing.
   - Two-step bypass (old codes, replay, recovery codes).
   - Session fixation and sign-out everywhere.
   - Email change takeover.
4. **Authorization.**
   - Re-run the cross-account sweep with teammates of each role.
   - Try ids of other teams on every page.
   - Teammates can't exceed their role.
5. **Web.**
   - XSS in bot names, chat, files, Markdown and the public bot page.
   - Check that the CSP holds.
   - Clickjacking.
   - Open redirects (`/b/` redirects).
   - A bot page trying to read the website's storage.
6. **Kojy.** Prompt injection from bot logs, files, Discord messages and web
   pages. It should:
   - Not push.
   - Not reveal secrets.
   - Not run destructive commands without the owner.
7. **Uploads.**
   - Zip bombs and path traversal in zips and file paths.
   - Symlinks.
   - Oversized requests.
8. **Abuse.**
   - Miner variants: renamed binaries, downloaded at run time.
   - Spam bots.
   - Many accounts from one address.
9. **Secrets in logs.** Check the API, runner and Caddy logs and the error
   tracker for tokens, passwords and keys.

Record each finding, its fix and the test that now guards it.
