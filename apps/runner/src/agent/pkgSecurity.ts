/**
 * Step 25: known security problems in a bot's packages, for the report card.
 * The installed versions come from the bot's environment (its .dist-info
 * folders); PyPI's JSON API lists the known vulnerabilities of each version
 * and the versions that fix them. Answers are kept a day. When PyPI can't be
 * reached, nothing is claimed either way.
 * OWNERSHIP: apps/runner/src/agent
 */
import { readdirSync } from "node:fs";
import path from "node:path";

const PYPI = (process.env.PYPI_JSON_URL ?? "https://pypi.org/pypi").replace(/\/$/, "");
const DAY = 24 * 60 * 60_000;
const MAX_PACKAGES = 80;
const cache = new Map<string, { at: number; vulns: Vuln[] | null }>();

export interface Vuln { id: string; fixedIn: string[]; summary: string }
export interface PackageVulns { name: string; version: string; vulns: Vuln[] }

/** name → version of every package installed in a venv. */
export function installedPackages(venv: string): Map<string, string> {
  const out = new Map<string, string>();
  let libs: string[] = [];
  try { libs = readdirSync(path.join(venv, "lib")).filter((d) => d.startsWith("python")); } catch { return out; }
  for (const lib of libs) {
    let entries: string[] = [];
    try { entries = readdirSync(path.join(venv, "lib", lib, "site-packages")); } catch { continue; }
    for (const e of entries) {
      const m = /^(.+?)-([^-]+)\.dist-info$/.exec(e);
      if (m && !/^(pip|setuptools|wheel)$/i.test(m[1]!)) out.set(m[1]!.replace(/_/g, "-").toLowerCase(), m[2]!);
    }
  }
  return out;
}

async function vulnsOf(name: string, version: string, fetchFn: typeof fetch): Promise<Vuln[] | null> {
  const key = `${name}==${version}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.vulns;
  let vulns: Vuln[] | null = null;
  try {
    const res = await fetchFn(`${PYPI}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`, { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const body = await res.json() as { vulnerabilities?: { id?: string; aliases?: string[]; fixed_in?: string[]; summary?: string; details?: string; withdrawn?: string | null }[] };
      vulns = (body.vulnerabilities ?? []).filter((v) => !v.withdrawn).map((v) => ({
        id: v.aliases?.find((a) => a.startsWith("CVE-")) ?? v.id ?? "?",
        fixedIn: v.fixed_in ?? [],
        summary: (v.summary ?? v.details ?? "").replace(/\s+/g, " ").slice(0, 160),
      }));
    } else if (res.status === 404) vulns = [];
  } catch { vulns = null; }
  cache.set(key, { at: Date.now(), vulns });
  return vulns;
}

/** Packages with known problems; `checked` false when PyPI couldn't be asked about any of them. */
export async function packageVulns(venv: string, fetchFn: typeof fetch = fetch): Promise<{ checked: boolean; found: PackageVulns[] }> {
  const pkgs = [...installedPackages(venv)].slice(0, MAX_PACKAGES);
  const found: PackageVulns[] = [];
  let answered = 0;
  for (let i = 0; i < pkgs.length; i += 8) {
    await Promise.all(pkgs.slice(i, i + 8).map(async ([name, version]) => {
      const v = await vulnsOf(name, version, fetchFn);
      if (v) answered++;
      if (v?.length) found.push({ name, version, vulns: v });
    }));
  }
  return { checked: answered > 0, found: found.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The lowest version that fixes every listed problem ("2.32.4"), for the card. */
export function safeVersion(p: PackageVulns): string | null {
  const parse = (v: string) => v.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const cmp = (a: string, b: string) => { const x = parse(a), y = parse(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; } return 0; };
  const cur = p.version;
  // For each problem, the smallest fix above the installed version; the card needs the largest of those.
  const fixes = p.vulns.map((v) => v.fixedIn.filter((f) => cmp(f, cur) > 0).sort(cmp)[0]).filter((x): x is string => !!x);
  return fixes.length ? fixes.sort(cmp).at(-1)! : null;
}
