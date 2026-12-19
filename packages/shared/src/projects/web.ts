/**
 * Step 34: a bot's web address. A bot started with a command gets PORT; when
 * its web address is on, KojyAI forwards /b/<uuid>/… to that port.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** The port a bot listens on (one per bot; given to it as PORT). */
export function botWebPort(projectId: number): number {
  return 20_000 + (projectId % 40_000);
}

/** The path its address starts with: its custom name when it has one, else its id. */
export const botWebPath = (uuid: string, name?: string | null) => `/b/${name || uuid}/`;

/**
 * Each bot's own address: https://<name or id>.<BOT_SITE_DOMAIN>/. A page there
 * is its own website (its own origin), so it runs without the sandbox that
 * /b/<key>/ needs, and official players (YouTube, maps) work in it. Null when
 * the server has no such domain (then only /b/<key>/ links exist).
 */
export function botSiteDomain(env: Record<string, string | undefined> = process.env): string | null {
  const d = (env.BOT_SITE_DOMAIN ?? "").trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
  return /^(?=.{4,200}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(d) ? d : null;
}

/** The bot's own address, or null when the server has none. */
export function botSiteUrl(uuid: string, name: string | null | undefined, domain: string | null): string | null {
  return domain ? `https://${name || uuid}.${domain}/` : null;
}

/** The bot key (id or custom name) a request's Host names, or null when it isn't a bot's own address. */
export function botHostKey(host: string | null | undefined, domain: string | null): string | null {
  if (!host || !domain) return null;
  const h = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!h.endsWith(`.${domain}`)) return null;
  const label = h.slice(0, -domain.length - 1);
  return UUID_LIKE.test(label) || WEB_NAME_RE.test(label) ? label : null;
}

/** A custom web address name: 3-40 lowercase letters, numbers and single dashes. */
export const WEB_NAME_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}[a-z0-9]$/;
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Words a bot's page may not use: it is served from the website's own address, so these could pass for KojyAI's own pages. */
const RESERVED_WORDS = ["kojy", "admin", "login", "logon", "signin", "sign-in", "signup", "sign-up", "password", "verify", "account", "support", "official", "billing", "payment", "secure", "auth", "oauth", "api", "staff", "moderator"];

/** Why a custom web address name can't be used, or null when it can. */
export function webNameProblem(name: string): string | null {
  if (!WEB_NAME_RE.test(name)) return "Use 3–40 lowercase letters, numbers and single dashes, starting and ending with a letter or number.";
  if (UUID_LIKE.test(name)) return "That looks like a bot id. Pick a name.";
  const word = RESERVED_WORDS.find((w) => name.includes(w));
  if (word) return `Names with "${word}" in them are kept for KojyAI's own pages. Pick another.`;
  return null;
}

/** A starting suggestion from the bot's name ("Amazon world" → "amazon-world"). */
export function webNameOf(botName: string): string {
  const base = botName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return base.length >= 3 ? base : `${base || "bot"}-site`;
}

export function hashWebPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${scryptSync(password, salt, 32).toString("base64")}`;
}

export function checkWebPassword(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(password, Buffer.from(salt, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}
