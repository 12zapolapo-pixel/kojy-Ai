/**
 * Egress firewall (security plan S0): what a bot may reach on the network.
 * OWNERSHIP: apps/runner
 *
 * Every bot runs as its own Linux user (sandbox.ts), so iptables can match a
 * bot's traffic by owner. All bot users (uid UID_BASE .. UID_BASE+UID_SPAN)
 * go through the KOJY_EGRESS chain:
 *
 *   1. replies on connections that are already open (the API reaching the
 *      bot's web address, its answers) pass;
 *   2. DNS to this machine's resolvers passes;
 *   3. per-bot holes: the bot's own web port and a test room's port, on
 *      127.0.0.1, for that bot only (KOJY_SELF);
 *   4. RUNNER_EGRESS_ALLOW: private addresses the owner chose to open
 *      (e.g. a self-hosted Lavalink: "10.0.0.5:2333");
 *   5. everything internal is refused: this machine (127/8, so Postgres,
 *      Redis and the API on localhost), private networks (10/8, 172.16/12,
 *      192.168/16, 100.64/10), the cloud metadata address 169.254.169.254
 *      and the rest of 169.254/16, multicast, and SMTP port 25 (spam);
 *   6. RUNNER_EGRESS=allowlist: only RUNNER_EGRESS_HOSTS (plus PyPI, Discord,
 *      Telegram, Highrise) are reachable, re-resolved every 5 minutes;
 *      otherwise the public internet is open.
 *
 * Refusals are counted per bot (KOJY_DENY has one rule per running bot), so
 * the runner can tell the admins which bot is knocking on internal doors.
 *
 * RUNNER_EGRESS=off turns it off. It needs root (or CAP_NET_ADMIN) and the
 * iptables owner match; without them the runner says so on the Status page.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createLogger } from "./logger.js";

const log = createLogger("egress");

const MODE = (process.env.RUNNER_EGRESS ?? "on").toLowerCase(); // on | allowlist | off
const UID_BASE = Number(process.env.RUNNER_SANDBOX_UID_BASE ?? 20000);
const UID_SPAN = 1_000_000;
const MAIN = "KOJY_EGRESS";
const SELF = "KOJY_SELF";
const DENY = "KOJY_DENY";
const ALLOW = "KOJY_ALLOW";

export const BLOCKED_V4 = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "0.0.0.0/8", "224.0.0.0/4", "240.0.0.0/4"];
export const BLOCKED_V6 = ["::1/128", "fc00::/7", "fe80::/10", "ff00::/8", "::ffff:0:0/96"];

/** Hosts a bot may always reach in allow-list mode. */
export const BASE_ALLOWED_HOSTS = [
  "pypi.org", "files.pythonhosted.org",
  "discord.com", "gateway.discord.gg", "cdn.discordapp.com", "media.discordapp.net",
  "api.telegram.org",
  "highrise.game", "webapi.highrise.game", "production.highrise.game",
];

let state: { enabled: boolean; mode: string; reason: string } = { enabled: false, mode: MODE, reason: "not started" };
let v6 = false;
/** Bots with holes and counters: uid -> their extra ports. */
const bots = new Map<number, Set<number>>();
let allowTimer: NodeJS.Timeout | null = null;

/**
 * The runner isn't root in Docker, so the image ships a copy of iptables that
 * only the "node" group can run, with just CAP_NET_ADMIN/CAP_NET_RAW (see the
 * Dockerfile). Outside Docker (root, dev) the normal one is used.
 */
const NET_DIR = process.env.RUNNER_IPTABLES_DIR ?? "/usr/local/libexec/kojy-net";
function binary(bin: "iptables" | "ip6tables"): string {
  const own = `${NET_DIR}/${bin}`;
  return existsSync(own) ? own : bin;
}
function run(bin: "iptables" | "ip6tables", args: string[]): { ok: boolean; out: string } {
  const r = spawnSync(binary(bin), ["-w", "5", ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
}
function ipt(args: string[], alsoV6 = true): void {
  const r = run("iptables", args);
  if (!r.ok) throw new Error(`iptables ${args.join(" ")}: ${r.out.trim()}`);
  if (alsoV6 && v6) run("ip6tables", args);
}

/** The DNS servers this machine uses (bots must be able to look names up). */
export function resolvers(text: string): string[] {
  return [...text.matchAll(/^\s*nameserver\s+(\S+)/gm)].map((m) => m[1]!).filter((ip) => /^[\d.]+$/.test(ip));
}

/**
 * Rules that let bots ask one resolver for addresses. Inside Docker the
 * resolver is 127.0.0.11, and Docker rewrites port 53 to a random port
 * before this firewall sees the packet, so the rewritten lookup is matched
 * by where it was first sent (conntrack's original destination) as well.
 * Without that, every bot's DNS failed ("Temporary failure in name resolution").
 */
export function dnsRules(ns: string): string[][] {
  const out: string[][] = [];
  for (const proto of ["udp", "tcp"]) {
    out.push(["-d", ns, "-p", proto, "--dport", "53", "-j", "ACCEPT"]);
    out.push(["-p", proto, "-m", "conntrack", "--ctorigdst", ns, "--ctorigdstport", "53", "-j", "ACCEPT"]);
  }
  return out;
}

/**
 * host:port of the services bots are given on purpose, which may sit on a
 * private address: the Lavalink music server, the server's outgoing HTTP
 * proxy, and a private package mirror (PIP_INDEX_URL / npm registry).
 */
export function serviceTargets(env: NodeJS.ProcessEnv = process.env): { host: string; port: number }[] {
  const out: { host: string; port: number }[] = [];
  const seen = new Set<string>();
  for (const raw of [env.LAVALINK_URL, env.HTTPS_PROXY ?? env.https_proxy, env.HTTP_PROXY ?? env.http_proxy, env.PIP_INDEX_URL, env.NPM_CONFIG_REGISTRY ?? env.npm_config_registry]) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      const t = { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || (u.protocol === "https:" || u.protocol === "wss:" ? 443 : 80)) };
      if (!seen.has(`${t.host}:${t.port}`)) { seen.add(`${t.host}:${t.port}`); out.push(t); }
    } catch { /* not a URL: nothing to open */ }
  }
  return out;
}

/** Opens the firewall for those services (their address and port only). */
async function allowServices(): Promise<void> {
  for (const t of serviceTargets()) {
    try {
      const ips = isIP(t.host) ? [t.host] : (await lookup(t.host, { all: true, family: 4 })).map((a) => a.address);
      for (const ip of ips) run("iptables", ["-I", MAIN, "2", "-d", ip, "-p", "tcp", "--dport", String(t.port), "-j", "ACCEPT"]);
      log.info({ host: t.host, port: t.port }, "Bots may reach this service");
    } catch (err) {
      log.warn({ err, host: t.host }, "Couldn't open the firewall for a service bots use");
    }
  }
}

/** "10.0.0.5:2333, 192.168.1.9" → {ip, port?} entries (bad ones are skipped). */
export function parseAllow(raw: string): { ip: string; port?: number }[] {
  return raw.split(/[,\s]+/).filter(Boolean).flatMap((item) => {
    const m = /^(\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?)(?::(\d{1,5}))?$/.exec(item);
    if (!m) return [];
    return [{ ip: m[1]!, ...(m[2] ? { port: Number(m[2]) } : {}) }];
  });
}

function flush(chain: string, both = true): void {
  run("iptables", ["-N", chain]);
  run("iptables", ["-F", chain]);
  if (both && v6) { run("ip6tables", ["-N", chain]); run("ip6tables", ["-F", chain]); }
}

/** Builds the chains. Safe to call again (it starts from empty chains). */
export function initEgress(sandboxOn: boolean): { enabled: boolean; mode: string; reason: string } {
  if (MODE === "off") return (state = { enabled: false, mode: MODE, reason: "RUNNER_EGRESS=off" });
  if (!sandboxOn) return (state = { enabled: false, mode: MODE, reason: "the bot sandbox is off, so bots can't be told apart on the network" });
  try {
    const probe = run("iptables", ["-L", "OUTPUT", "-n"]);
    if (!probe.ok) throw new Error(`iptables isn't usable here (${probe.out.trim().slice(0, 200) || "not installed"}); give the runner CAP_NET_ADMIN`);
    v6 = run("ip6tables", ["-L", "OUTPUT", "-n"]).ok;
    for (const c of [SELF, DENY, ALLOW, MAIN]) flush(c);
    const owner = ["-m", "owner", "--uid-owner", `${UID_BASE}-${UID_BASE + UID_SPAN}`];
    // Hook into OUTPUT once.
    for (const bin of ["iptables", ...(v6 ? ["ip6tables"] as const : [])] as const) {
      if (!run(bin, ["-C", "OUTPUT", ...owner, "-j", MAIN]).ok) run(bin, ["-I", "OUTPUT", "1", ...owner, "-j", MAIN]);
    }
    ipt(["-A", MAIN, "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "ACCEPT"]);
    for (const ns of resolvers(safeRead("/etc/resolv.conf"))) for (const rule of dnsRules(ns)) ipt(["-A", MAIN, ...rule], false);
    ipt(["-A", MAIN, "-j", SELF]);
    for (const a of parseAllow(process.env.RUNNER_EGRESS_ALLOW ?? "")) {
      ipt(["-A", MAIN, "-d", a.ip, ...(a.port ? ["-p", "tcp", "--dport", String(a.port)] : []), "-j", "ACCEPT"], false);
    }
    for (const net of BLOCKED_V4) ipt(["-A", MAIN, "-d", net, "-j", DENY], false);
    if (v6) for (const net of BLOCKED_V6) run("ip6tables", ["-A", MAIN, "-d", net, "-j", DENY]);
    ipt(["-A", MAIN, "-p", "tcp", "--dport", "25", "-j", DENY]);
    if (MODE === "allowlist") {
      ipt(["-A", MAIN, "-j", ALLOW]);
      ipt(["-A", MAIN, "-j", DENY]);
      void refreshAllowList();
      allowTimer ??= setInterval(() => void refreshAllowList(), 5 * 60_000);
      allowTimer.unref();
    }
    // Anything that reaches the end of DENY without a per-bot rule is still refused.
    ipt(["-A", DENY, "-j", "REJECT"]);
    for (const [uid, ports] of bots) addBotRules(uid, ports);
    state = { enabled: true, mode: MODE, reason: MODE === "allowlist" ? "bots reach only the allowed hosts" : "bots can't reach this server's internal services or private networks" };
    log.info({ mode: MODE, v6 }, "Bot network firewall is on");
    void allowServices();
  } catch (err) {
    state = { enabled: false, mode: MODE, reason: (err as Error).message };
    log.warn({ reason: state.reason }, "⚠ Bot network firewall is OFF: bots can reach this server's internal services");
  }
  return state;
}

function safeRead(p: string): string { try { return readFileSync(p, "utf8"); } catch { return ""; } }

async function refreshAllowList(): Promise<void> {
  const hosts = [...BASE_ALLOWED_HOSTS, ...(process.env.RUNNER_EGRESS_HOSTS ?? "").split(/[,\s]+/).filter(Boolean)];
  const ips = new Set<string>();
  await Promise.all(hosts.map(async (h) => {
    try { for (const a of await lookup(h, { all: true, family: 4 })) ips.add(a.address); } catch { /* skipped this round */ }
  }));
  run("iptables", ["-F", ALLOW]);
  for (const ip of ips) run("iptables", ["-A", ALLOW, "-d", ip, "-j", "ACCEPT"]);
}

function addBotRules(uid: number, ports: Set<number>): void {
  const owner = ["-m", "owner", "--uid-owner", String(uid)];
  for (const port of ports) run("iptables", ["-A", SELF, ...owner, "-d", "127.0.0.1", "-p", "tcp", "--dport", String(port), "-j", "ACCEPT"]);
  // Its own counted refusal, ahead of the catch-all REJECT.
  run("iptables", ["-I", DENY, "1", ...owner, "-j", "REJECT"]);
}

function removeBotRules(uid: number, ports: Set<number>): void {
  const owner = ["-m", "owner", "--uid-owner", String(uid)];
  for (const port of ports) run("iptables", ["-D", SELF, ...owner, "-d", "127.0.0.1", "-p", "tcp", "--dport", String(port), "-j", "ACCEPT"]);
  run("iptables", ["-D", DENY, ...owner, "-j", "REJECT"]);
}

/** A bot is starting: its own web port (if any) is reachable to it alone, and its refusals are counted. */
export function openForBot(uid: number, ports: number[] = []): void {
  const had = bots.get(uid);
  if (had) { if (state.enabled) removeBotRules(uid, had); }
  const set = new Set([...(had ?? []), ...ports]);
  bots.set(uid, set);
  if (state.enabled) addBotRules(uid, set);
}

/** A temporary hole (a test room's port) for one bot; returns the function that closes it. */
export function holeForBot(uid: number, port: number): () => void {
  if (!state.enabled) return () => undefined;
  const rule = [SELF, "-m", "owner", "--uid-owner", String(uid), "-d", "127.0.0.1", "-p", "tcp", "--dport", String(port), "-j", "ACCEPT"];
  run("iptables", ["-I", ...rule]);
  return () => { run("iptables", ["-D", ...rule]); };
}

export function closeForBot(uid: number): void {
  const had = bots.get(uid);
  if (!had) return;
  if (state.enabled) removeBotRules(uid, had);
  bots.delete(uid);
}

/** Refused packets per bot uid since the rules were made. */
export function refusedCounts(): Map<number, number> {
  const out = new Map<number, number>();
  if (!state.enabled) return out;
  const r = run("iptables", ["-L", DENY, "-v", "-x", "-n"]);
  for (const line of r.out.split("\n")) {
    const m = /^\s*(\d+)\s+\d+\s+REJECT.*owner UID match (\d+)\b/.exec(line);
    if (m) out.set(Number(m[2]), Number(m[1]));
  }
  return out;
}

export function egressReport(): { enabled: boolean; mode: string; reason: string } {
  return { ...state };
}

/** Tests only: take the firewall out again (the hook in OUTPUT and the chains). */
export function _removeEgressForTests(): void {
  const owner = ["-m", "owner", "--uid-owner", `${UID_BASE}-${UID_BASE + UID_SPAN}`];
  for (const bin of ["iptables", ...(v6 ? ["ip6tables"] as const : [])] as const) {
    while (run(bin, ["-D", "OUTPUT", ...owner, "-j", MAIN]).ok) { /* every copy */ }
    for (const c of [MAIN, SELF, ALLOW, DENY]) { run(bin, ["-F", c]); }
    for (const c of [MAIN, SELF, ALLOW, DENY]) { run(bin, ["-X", c]); }
  }
  if (allowTimer) { clearInterval(allowTimer); allowTimer = null; }
  bots.clear();
  state = { enabled: false, mode: MODE, reason: "removed" };
}
