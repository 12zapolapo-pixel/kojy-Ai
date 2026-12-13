/**
 * Security plan S4: abuse checks before a bot starts. Crypto miners are the
 * usual abuse of free bot hosting: their code (or the files they download and
 * run) carries tell-tale markers. A bot whose files have them doesn't start;
 * the admins get an alert and an audit entry, and can take the bot down.
 *
 * Kept deliberately narrow (no false alarms for ordinary bots): the mining
 * pool protocol, the well-known miner programs and their command-line flags.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const MINER = [
  { re: /\bstratum\+(?:tcp|ssl|tls):\/\//i, what: "a mining pool address (stratum)" },
  { re: /\bxmrig\b/i, what: "the XMRig miner" },
  { re: /\b(?:cpuminer|minerd|ethminer|nbminer|t-rex|lolminer|phoenixminer|cgminer|bfgminer|nanominer|srbminer|teamredminer)\b/i, what: "a crypto-mining program" },
  { re: /--donate-level\b|--randomx-|\brandomx\b.{0,40}\b(?:hashrate|threads)\b/i, what: "crypto-miner settings" },
  { re: /\b(?:coinhive|cryptonight|monero(?:ocean)?\.stream|supportxmr\.com|nanopool\.org|2miners\.com|minexmr\.com|f2pool\.com|hashvault\.pro|unmineable\.com)\b/i, what: "a crypto-mining pool" },
];
const TEXT = /\.(py|js|mjs|cjs|ts|sh|bash|json|ya?ml|toml|ini|cfg|txt|env|conf)$|(^|\/)(Dockerfile|Procfile|Makefile)$/i;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".logs", ".snapshots", ".cache"]);
const MAX_FILE = 512 * 1024;
const MAX_FILES = 2000;

export interface AbuseFinding { file: string; what: string }

/** Miner markers in one file's text (the first one found), or null. */
export function minerSignal(text: string): string | null {
  for (const m of MINER) if (m.re.test(text)) return m.what;
  return null;
}

/** Scans a bot's folder (text files only, size-capped). */
export function scanForAbuse(dir: string): AbuseFinding[] {
  const out: AbuseFinding[] = [];
  let seen = 0;
  const walk = (d: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      if (seen >= MAX_FILES || out.length >= 5) return;
      const p = path.join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) walk(p, r); continue; }
      if (!st.isFile() || st.size > MAX_FILE || !TEXT.test(name)) continue;
      seen++;
      let text: string;
      try { text = readFileSync(p, "utf8"); } catch { continue; }
      const what = minerSignal(text);
      if (what) out.push({ file: r, what });
    }
  };
  walk(dir, "");
  return out;
}
