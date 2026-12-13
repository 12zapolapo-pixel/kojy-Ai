/**
 * Plain words for why installing a bot's packages failed, and a check that
 * the bot server can reach the package site at all (for the Status page).
 * OWNERSHIP: apps/runner/src
 *
 * Before: a failed install said "python -m pip install failed (exit 1)", and
 * behind a company proxy the console filled with pip's retry warnings. Now
 * the start fails with one line that says what's wrong and what to set:
 * "Can't reach PyPI: certificate problem …", "… proxy problem …", or for a
 * package that doesn't exist or can't be built, which one and why.
 */

import { spawn } from "node:child_process";

export type PipProblemKind = "certificate" | "proxy" | "dns" | "timeout" | "connection" | "not-found" | "python-version" | "build";
export interface PipProblem { kind: PipProblemKind; message: string }

/** host:port of a proxy URL, without any username or password. */
export function proxyAddress(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.includes("://") ? url : `http://${url}`);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}`;
  } catch { return null; }
}

/** "PyPI" for pypi.org, otherwise the package index's host. */
function indexName(output: string, env: NodeJS.ProcessEnv): string {
  const url = /Looking in indexes: (\S+)/.exec(output)?.[1]?.replace(/,$/, "") ?? env.PIP_INDEX_URL;
  if (!url) return "PyPI";
  try {
    const host = new URL(url).hostname;
    return /(^|\.)(pypi\.org|pythonhosted\.org)$/.test(host) ? "PyPI" : host;
  } catch { return "PyPI"; }
}

const MIRROR = "or set PIP_INDEX_URL to a package mirror the server can reach";

/**
 * What went wrong, from pip's output (or the package-site check's): null
 * when it's nothing recognised (the console still has pip's own words).
 * Network problems win over "no matching distribution", which pip also
 * prints when it couldn't connect at all.
 */
export function explainPipFailure(output: string, env: NodeJS.ProcessEnv = process.env): PipProblem | null {
  const where = indexName(output, env);
  // The package-site check says which proxy it went through ("Using proxy: host:port").
  const usedProxy = /Using proxy: (\S+)/.exec(output)?.[1] ?? null;
  const proxy = usedProxy ?? proxyAddress(env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy);
  const cantReach = `Can't reach ${where}`;

  if (/CERTIFICATE_VERIFY_FAILED|SSLCertVerificationError|certificate verify failed|problem confirming the ssl certificate|self[- ]signed certificate/i.test(output)) {
    return {
      kind: "certificate",
      message: `${cantReach}: certificate problem. Something on the server's network replaces HTTPS certificates (usually a company proxy or firewall), so pip can't trust the package site. `
        + `Give pip that network's CA certificate (PIP_CERT=/path/to/ca.pem in .env), ${MIRROR}.`,
    };
  }
  const tunnel = /Tunnel connection failed: (\d{3})[^'")\n]*/.exec(output);
  const proxyRefused = proxy && new RegExp(`host='${proxy.split(":")[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}', port=${proxy.split(":")[1] ?? "\\d+"}\\)[^\\n]*(Connection refused|timed out|No route)`, "i").test(output);
  // Through a proxy, a failure to connect at all is a failure to reach the proxy itself.
  const proxyUnreachable = !!usedProxy && /Connection refused|timed out|Name or service not known|Temporary failure in name resolution|No route to host|Errno -[23]\b/i.test(output);
  if (tunnel || proxyRefused || proxyUnreachable || /ProxyError|Cannot connect to proxy|Unable to connect to proxy|407 Proxy Authentication/i.test(output)) {
    const detail = tunnel?.[1] === "407" || /407 Proxy Authentication/.test(output)
      ? "it asks for a username and password (HTTP 407): put them in the proxy address, http://user:password@host:port"
      : tunnel ? `it answered HTTP ${tunnel[1]}`
        : /Connection refused/i.test(output) ? "nothing answers at that address"
          : /Name or service not known|name resolution|Errno -[23]\b/i.test(output) ? "its address can't be looked up"
            : /timed out/i.test(output) ? "it doesn't answer (timed out)"
              : "the connection through it failed";
    return {
      kind: "proxy",
      message: `${cantReach}: proxy problem. pip couldn't get through the proxy${proxy ? ` (${proxy})` : ""}: ${detail}. Check HTTPS_PROXY, HTTP_PROXY and NO_PROXY in .env.`,
    };
  }
  if (/NameResolutionError|Failed to resolve|Name or service not known|Temporary failure in name resolution|nodename nor servname|getaddrinfo failed|\[Errno -[23]\]/i.test(output)) {
    return {
      kind: "dns",
      message: `${cantReach}: the bot server can't look up its address (no DNS or no internet). Check the server's internet connection; behind a company network, set HTTPS_PROXY in .env, ${MIRROR}.`,
    };
  }
  if (/ConnectTimeoutError|ReadTimeoutError|Read timed out|Connection to \S+ timed out|timed out\b/i.test(output)) {
    return {
      kind: "timeout",
      message: `${cantReach}: the connection timed out (a firewall may be blocking it, or the network is very slow). It's tried again by itself; behind a company network, set HTTPS_PROXY in .env.`,
    };
  }
  if (/NewConnectionError|Failed to establish a new connection|Connection refused|Connection reset|Network is unreachable|No route to host|RemoteDisconnected/i.test(output)) {
    return {
      kind: "connection",
      message: `${cantReach}: the connection failed (a firewall, or the server has no direct internet access). Behind a company network, set HTTPS_PROXY in .env, ${MIRROR}.`,
    };
  }

  const python = /Package '([^']+)' requires a different Python: ([\d.]+) not in '([^']+)'/.exec(output);
  if (python) {
    return { kind: "python-version", message: `Installing packages failed: ${python[1]} needs Python ${python[3]}, and this server has Python ${python[2]}. Pin an older version of ${python[1]} in requirements.txt.` };
  }
  const missing = /No matching distribution found for ([^\s]+)/.exec(output);
  if (missing) {
    const newerPython = /require a different python version: ([^\n]+)/i.test(output);
    return {
      kind: "not-found",
      message: newerPython
        ? `Installing packages failed: no version of “${missing[1]}” works with this server's Python (the ones that match need another Python version). Pin a version that supports it in requirements.txt.`
        : `Installing packages failed: ${where} has no package “${missing[1]}” (check its name and version in requirements.txt).`,
    };
  }
  const build = /(?:Failed to build|Could not build wheels for|Failed building wheel for) ([\w.-]+)/.exec(output);
  if (build) {
    const pkg = build[1]!;
    const python = pythonIn(output);
    const on = python ? `Python ${python}` : "this server's Python";
    const parent = neededBy(output, pkg);
    if (!parent) {
      return { kind: "build", message: `Installing packages failed: ${pkg} couldn't be built on ${on} (there's no ready-made version of it for it). Pin a version that has one in requirements.txt, or remove it if the bot doesn't need it.` };
    }
    // Pulled in by another package: pinning it in requirements.txt won't help.
    const fix = parent.toLowerCase() === "highrise-bot-sdk"
      ? `Highrise bots need Python ${HIGHRISE_PYTHON}: set PYTHON_BIN in .env to a Python ${HIGHRISE_PYTHON}.`
      : `Pin an older version of ${parent} in requirements.txt, or run bots on an older Python (PYTHON_BIN in .env).`;
    return { kind: "build", message: `Installing packages failed: ${pkg}, which ${parent} needs, couldn't be built on ${on} (there's no ready-made version of it for it). ${fix}` };
  }
  return null;
}

/**
 * The Python version Highrise bots install on. highrise-bot-sdk 25.x needs
 * pendulum 2, which has no ready-made build for Python 3.12 or newer and
 * can't be built there (it uses distutils, removed in 3.12).
 */
export const HIGHRISE_PYTHON = "3.11";

/** Why Highrise bots can't install on this Python version, or null if they can. */
export function highrisePythonProblem(version: string | null): string | null {
  const minor = version && /^3\.(\d+)/.exec(version)?.[1];
  if (!minor || Number(minor) < 12) return null;
  return `Highrise bots can't install on Python ${version}, which this server runs them with: their SDK needs pendulum 2, which doesn't build on Python 3.12 or newer. Set PYTHON_BIN in .env to a Python ${HIGHRISE_PYTHON}.`;
}

/** The Python version pip ran on, from the paths in its output ("…/lib/python3.13/…"). */
function pythonIn(output: string): string | null {
  return /\/lib\/python(3\.\d+)\//.exec(output)?.[1] ?? null;
}

/** The package in requirements.txt that pulled `pkg` in, if it isn't there itself. */
function neededBy(output: string, pkg: string): string | null {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const from = new RegExp(`^Collecting ${escaped}(?![\\w.-])[^\\n]*\\(from ([^)\\n]+)\\)`, "im").exec(output)?.[1];
  if (!from) return null;
  // "pendulum<3->highrise-bot-sdk==25.1.0->-r requirements.txt (line 1": the
  // last package in the chain (a "-r file" link means it's listed there).
  const packages = from.split("->").map((link) => /^[A-Za-z0-9][\w.-]*/.exec(link.trim())?.[0]).filter(Boolean);
  return packages.at(-1) ?? null;
}

/**
 * Reaches the package index the way the bot's pip will (same proxy and
 * certificate settings), without installing anything. Run with the bot
 * environment's variables; prints "OK" or the error.
 */
export const PACKAGE_SITE_CHECK = `
import os, ssl, sys, urllib.request
print("Python: %d.%d" % sys.version_info[:2])
url = (os.environ.get("PIP_INDEX_URL") or "https://pypi.org/simple").rstrip("/") + "/pip/"
print("Looking in indexes: " + url.rsplit("/pip/", 1)[0])
try:
    from urllib.parse import urlsplit
    host = urlsplit(url).hostname or ""
    proxy = urllib.request.getproxies().get(urlsplit(url).scheme)
    if proxy and not urllib.request.proxy_bypass(host):
        p = urlsplit(proxy if "://" in proxy else "http://" + proxy)
        print("Using proxy: %s%s" % (p.hostname, ":%d" % p.port if p.port else ""))
except Exception:
    pass
try:
    cafile = os.environ.get("PIP_CERT") or os.environ.get("REQUESTS_CA_BUNDLE") or None
    ctx = ssl.create_default_context(cafile=cafile)
    req = urllib.request.Request(url, headers={"User-Agent": "KojyAI package-site check"})
    urllib.request.urlopen(req, timeout=10, context=ctx).read(512)
    print("OK")
except Exception as e:
    reason = getattr(e, "reason", None)
    print(type(e).__name__, repr(reason) if reason is not None else "", e)
    sys.exit(1)
`;

export interface PackageSiteStatus {
  ok: boolean; checkedAt: number; index: string; problem: string | null;
  /** The Python bots run on ("3.11"), and why Highrise bots can't install on it (null if they can). */
  python: string | null; pythonProblem: string | null;
}

/** Runs the check with `python`; never throws. */
export function checkPackageSite(python: string, env: NodeJS.ProcessEnv, timeoutMs = 20_000): Promise<PackageSiteStatus> {
  return new Promise((resolve) => {
    let out = "";
    let finished = false;
    const done = (ok: boolean, text: string) => {
      if (finished) return;
      finished = true;
      const problem = ok ? null : explainPipFailure(text, env)?.message ?? `Can't reach ${indexName(text, env)}: ${text.split("\n").filter((l) => l && !/^(Looking in indexes|Python): /.test(l)).pop()?.slice(0, 200) ?? "no answer"}`;
      const python = /^Python: (3\.\d+)$/m.exec(text)?.[1] ?? null;
      resolve({ ok, checkedAt: Date.now(), index: indexName(text, env), problem, python, pythonProblem: highrisePythonProblem(python) });
    };
    try {
      const child = spawn(python, ["-I", "-c", PACKAGE_SITE_CHECK], { env, stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => { child.kill("SIGKILL"); done(false, `${out}\nConnection to the package site timed out`); }, timeoutMs);
      child.stdout.on("data", (c: Buffer) => { out += c.toString(); });
      child.stderr.on("data", (c: Buffer) => { out += c.toString(); });
      child.once("error", (err) => { clearTimeout(timer); done(false, err.message); });
      child.once("exit", (code) => { clearTimeout(timer); done(code === 0 && /\bOK\b/.test(out), out); });
    } catch (err) {
      done(false, err instanceof Error ? err.message : String(err));
    }
  });
}
