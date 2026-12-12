/**
 * Step 11: clearer errors for web search and installs.
 *
 * - web_search uses a search service when its key is set, keeps the
 *   DuckDuckGo page as backup, and says "search is unavailable" (not "no
 *   results") when every one fails.
 * - pip's network failures become one plain line: "Can't reach PyPI:
 *   certificate problem / proxy problem / …". The pip output below was
 *   captured from real pip runs (pip 26) against a dead proxy, a proxy that
 *   wants a password, an unknown host and a self-signed certificate.
 * - The package-site check (Status page) reaches the index the way bots'
 *   pip does, and explains a failure the same way.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { webSearch, searchSourceNames } from "../../../apps/runner/src/agent/webSearch.js";
import { checkPackageSite, explainPipFailure, highrisePythonProblem, proxyAddress } from "../../../apps/runner/src/pipErrors.js";
import type { FetchedPage } from "../../../apps/runner/src/agent/webFetch.js";

type Call = { url: string; method?: string | undefined; headers?: Record<string, string> | undefined; body?: string | undefined };
const page = (status: number, text: string): FetchedPage => ({ url: "", status, contentType: "", text, clipped: false });

/** A fake network: answers by host, records every request. */
function net(answers: Record<string, FetchedPage | Error>) {
  const calls: Call[] = [];
  const fetch = async (url: string, opts?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    calls.push({ url, method: opts?.method, headers: opts?.headers, body: opts?.body });
    const a = answers[new URL(url).hostname];
    if (!a) throw new Error(`getaddrinfo ENOTFOUND ${new URL(url).hostname}`);
    if (a instanceof Error) throw a;
    return a;
  };
  return { calls, fetch };
}

const DDG = `<div class="result results_links web-result "><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://docs.python.org/3/library/sqlite3.html">sqlite3 — DB-API</a></h2>
<a class="result__snippet" href="https://docs.python.org/3/library/sqlite3.html">The <b>sqlite3</b> module.</a></div>`;

describe("web_search", () => {
  it("uses a search service when its key is set, and strips its markup", async () => {
    const { calls, fetch } = net({
      "api.search.brave.com": page(200, JSON.stringify({ web: { results: [{ title: "discord.py <strong>Embeds</strong>", url: "https://discordpy.readthedocs.io/embed", description: "Use <strong>Embed</strong>." }] } })),
    });
    const r = await webSearch("discord.py embed", { env: { BRAVE_SEARCH_API_KEY: "bk-1" }, fetch });
    expect(r).toEqual({ kind: "results", source: "Brave Search", results: [{ title: "discord.py Embeds", url: "https://discordpy.readthedocs.io/embed", snippet: "Use Embed." }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers?.["x-subscription-token"]).toBe("bk-1");
  });

  it("falls back to the DuckDuckGo page when the service refuses the key", async () => {
    const { calls, fetch } = net({ "api.search.brave.com": page(401, "{}"), "html.duckduckgo.com": page(200, DDG) });
    const r = await webSearch("sqlite3", { env: { BRAVE_SEARCH_API_KEY: "bad" }, fetch });
    expect(r.kind).toBe("results");
    expect(r.kind === "results" && r.source).toBe("DuckDuckGo");
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["api.search.brave.com", "html.duckduckgo.com"]);
  });

  it("says search is unavailable, with each reason, when every source fails", async () => {
    const { fetch } = net({ "api.search.brave.com": page(429, "{}") });
    const r = await webSearch("x", { env: { BRAVE_SEARCH_API_KEY: "k" }, fetch });
    expect(r).toEqual({ kind: "unavailable", reasons: ["Brave Search's search limit is used up for now", "the DuckDuckGo page: this server can't look up its address (no DNS or internet)"] });
  });

  it("tells a real 'nothing found' apart from a page it can't read", async () => {
    const empty = net({ "html.duckduckgo.com": page(200, '<div class="no-results">No results.</div>') });
    expect(await webSearch("zzqx", { env: {}, fetch: empty.fetch })).toEqual({ kind: "empty", source: "DuckDuckGo" });
    const changed = net({ "html.duckduckgo.com": page(200, "<html><body><form>Are you a robot?</form></body></html>") });
    const r = await webSearch("zzqx", { env: {}, fetch: changed.fetch });
    expect(r.kind).toBe("unavailable");
    expect(r.kind === "unavailable" && r.reasons[0]).toContain("can't read (it changed, or asked for a robot check)");
    const captcha = net({ "html.duckduckgo.com": page(202, "") });
    const c = await webSearch("zzqx", { env: {}, fetch: captcha.fetch });
    expect(c.kind === "unavailable" && c.reasons[0]).toContain("robot check");
  });

  it("a service that finds nothing doesn't hide the backup's results", async () => {
    const { fetch } = net({ "api.tavily.com": page(200, JSON.stringify({ results: [] })), "html.duckduckgo.com": page(200, DDG) });
    const r = await webSearch("sqlite3", { env: { TAVILY_API_KEY: "tv" }, fetch });
    expect(r.kind === "results" && r.source).toBe("DuckDuckGo");
  });

  it("Tavily and Serper requests carry their key; placeholder keys are ignored", async () => {
    const { calls, fetch } = net({
      "api.tavily.com": page(200, JSON.stringify({ results: [{ title: "A", url: "https://a.example/x", content: "aa" }] })),
    });
    await webSearch("q", { env: { TAVILY_API_KEY: "tv-2" }, fetch });
    expect(calls[0]).toMatchObject({ method: "POST", headers: expect.objectContaining({ authorization: "Bearer tv-2" }) });
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ api_key: "tv-2", query: "q" });

    const s = net({ "google.serper.dev": page(200, JSON.stringify({ organic: [{ title: "B", link: "https://b.example/", snippet: "bb" }] })) });
    const r = await webSearch("q", { env: { SERPER_API_KEY: "sp" }, fetch: s.fetch });
    expect(r).toMatchObject({ kind: "results", source: "Serper (Google)", results: [{ url: "https://b.example/" }] });
    expect(s.calls[0]!.headers?.["x-api-key"]).toBe("sp");

    expect(searchSourceNames({ BRAVE_SEARCH_API_KEY: "your_key_here", TAVILY_API_KEY: "placeholder" })).toEqual(["the DuckDuckGo page"]);
    expect(searchSourceNames({ BRAVE_SEARCH_API_KEY: "a", SERPER_API_KEY: "b" })).toEqual(["Brave Search", "Serper", "the DuckDuckGo page"]);
  });
});

describe("what Kojy is told", () => {
  it("unavailable search isn't reported as 'no results'", async () => {
    const saved = { ...process.env };
    for (const k of ["BRAVE_SEARCH_API_KEY", "TAVILY_API_KEY", "SERPER_API_KEY"]) delete process.env[k];
    process.env.KOJY_SEARCH_URL = "http://127.0.0.1:9/html/?q="; // a private address: refused before any request
    try {
      const { runCodeTool } = await import("../../../apps/runner/src/agent/codeTools.js");
      const r = (await runCodeTool("web_search", { query: "discord.py embed" }, { project: { uuid: "11111111-2222-4333-8444-555555555555" } } as never, {} as never))!;
      expect(r.ok).toBe(false);
      expect(r.summary).toBe("Web search unavailable");
      expect(r.output).toMatch(/^Search is unavailable right now \(the DuckDuckGo page: /);
      expect(r.output).toContain("This doesn't mean there are no results.");
    } finally {
      process.env = saved;
    }
  });
});

const NOT_FOUND = "ERROR: Could not find a version that satisfies the requirement six (from versions: none)\nERROR: No matching distribution found for six";

describe("pip's failures in plain words", () => {
  it("a certificate replaced by the network", () => {
    const out = `Looking in indexes: https://pypi.org/simple
Could not fetch URL https://pypi.org/simple/six/: There was a problem confirming the ssl certificate: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: self-signed certificate (_ssl.c:1035) - skipping
${NOT_FOUND}`;
    const p = explainPipFailure(out, {})!;
    expect(p.kind).toBe("certificate");
    expect(p.message).toMatch(/^Can't reach PyPI: certificate problem\./);
    expect(p.message).toContain("PIP_CERT");
  });

  it("a proxy that isn't there, and one that wants a password", () => {
    const refused = `Looking in indexes: https://pypi.org/simple
WARNING: Retrying (Retry(total=0, connect=None, read=None, redirect=None, status=None)) after connection broken by 'NewConnectionError("HTTPSConnection(host='127.0.0.1', port=9): Failed to establish a new connection: [Errno 111] Connection refused")': /simple/six/
${NOT_FOUND}`;
    const a = explainPipFailure(refused, { HTTPS_PROXY: "http://bob:secret@127.0.0.1:9" })!;
    expect(a.kind).toBe("proxy");
    expect(a.message).toBe("Can't reach PyPI: proxy problem. pip couldn't get through the proxy (127.0.0.1:9): nothing answers at that address. Check HTTPS_PROXY, HTTP_PROXY and NO_PROXY in .env.");
    expect(a.message).not.toContain("secret");

    const auth = `WARNING: Retrying (Retry(total=0)) after connection broken by 'OSError('Tunnel connection failed: 407 Proxy Authentication Required')': /simple/six/\n${NOT_FOUND}`;
    const b = explainPipFailure(auth, { https_proxy: "http://proxy.corp:3128" })!;
    expect(b.kind).toBe("proxy");
    expect(b.message).toContain("(proxy.corp:3128): it asks for a username and password (HTTP 407)");
    // Older pip (urllib3 1.x) words it as a ProxyError.
    expect(explainPipFailure("after connection broken by 'ProxyError('Cannot connect to proxy.', NewConnectionError(...))'", {})!.kind).toBe("proxy");
  });

  it("no DNS, a timeout, a refused connection", () => {
    const dns = `WARNING: Retrying (Retry(total=0)) after connection broken by 'NameResolutionError("HTTPSConnection(host='pypi.org', port=443): Failed to resolve 'pypi.org' ([Errno -3] Temporary failure in name resolution)")': /simple/six/\n${NOT_FOUND}`;
    expect(explainPipFailure(dns, {})).toMatchObject({ kind: "dns", message: expect.stringMatching(/^Can't reach PyPI: the bot server can't look up its address/) });
    const slow = `WARNING: Retrying (Retry(total=4)) after connection broken by 'ConnectTimeoutError(<HTTPSConnection(host='pypi.org', port=443)>, 'Connection to pypi.org timed out. (connect timeout=15)')': /simple/six/\n${NOT_FOUND}`;
    expect(explainPipFailure(slow, {})!.kind).toBe("timeout");
    const refused = `after connection broken by 'NewConnectionError("HTTPSConnection(host='pypi.org', port=443): Failed to establish a new connection: [Errno 111] Connection refused")'\n${NOT_FOUND}`;
    expect(explainPipFailure(refused, {})!.kind).toBe("connection");
  });

  it("names a package mirror instead of PyPI", () => {
    const out = `Looking in indexes: https://pypi.corp.example/simple\nWARNING: Retrying (Retry(total=0)) after connection broken by 'NameResolutionError("Failed to resolve 'pypi.corp.example'")'\n${NOT_FOUND}`;
    expect(explainPipFailure(out, {})!.message).toMatch(/^Can't reach pypi\.corp\.example:/);
  });

  it("a package that doesn't exist, needs another Python, or can't be built", () => {
    expect(explainPipFailure("ERROR: Could not find a version that satisfies the requirement discord.pyy (from versions: none)\nERROR: No matching distribution found for discord.pyy", {})!.message)
      .toBe("Installing packages failed: PyPI has no package “discord.pyy” (check its name and version in requirements.txt).");
    expect(explainPipFailure("ERROR: Package 'numpy' requires a different Python: 3.11.2 not in '>=3.12'", {})!.message)
      .toBe("Installing packages failed: numpy needs Python >=3.12, and this server has Python 3.11.2. Pin an older version of numpy in requirements.txt.");
    expect(explainPipFailure("INFO: pip is looking at multiple versions\nERROR: Ignored the following versions that require a different python version: 2.0 Requires-Python >=3.12\nERROR: No matching distribution found for foo>=2", {})!.kind).toBe("not-found");
    expect(explainPipFailure("error: subprocess-exited-with-error\n  Building wheel for pendulum (pyproject.toml) did not run successfully.\nFailed to build pendulum\nERROR: Could not build wheels for pendulum", {})!)
      .toMatchObject({ kind: "build", message: expect.stringContaining("pendulum couldn't be built on this server's Python") });
    expect(explainPipFailure("Successfully installed six-1.17.0", {})).toBeNull();
  });

  it("a package pulled in by another one: names both, and doesn't say to pin it (real pip output, Python 3.13)", () => {
    // Trimmed from `pip install highrise-bot-sdk` on Python 3.13 (2026-12-12).
    const out = `Collecting highrise-bot-sdk==25.1.0 (from -r /srv/projects/b1/requirements.txt (line 1))
Collecting pendulum<3.0.0,>=2.1.2 (from highrise-bot-sdk==25.1.0->-r /srv/projects/b1/requirements.txt (line 1))
  Using cached pendulum-2.1.2.tar.gz (81 kB)
Collecting python-dateutil<3.0,>=2.6 (from pendulum<3.0.0,>=2.1.2->highrise-bot-sdk)
Building wheels for collected packages: pendulum
  error: subprocess-exited-with-error
  × Building wheel for pendulum (pyproject.toml) did not run successfully.
        File "/tmp/pip-install-9cnmg1qu/pendulum_21a1/build.py", line 5, in <module>
          from distutils.command.build_ext import build_ext
      ModuleNotFoundError: No module named 'distutils'
        File "/srv/venvs/b1/lib/python3.13/site-packages/pip/_vendor/pyproject_hooks/_in_process/_in_process.py", line 389, in <module>
  ERROR: Failed building wheel for pendulum
Failed to build pendulum`;
    expect(explainPipFailure(out, {})!.message).toBe("Installing packages failed: pendulum, which highrise-bot-sdk needs, couldn't be built on Python 3.13 (there's no ready-made version of it for it). Highrise bots need Python 3.11: set PYTHON_BIN in .env to a Python 3.11.");

    const other = "Collecting numpy<2 (from pandas==1.5.3)\n  ERROR: Failed building wheel for numpy\nFailed to build numpy";
    expect(explainPipFailure(other, {})!.message).toBe("Installing packages failed: numpy, which pandas needs, couldn't be built on this server's Python (there's no ready-made version of it for it). Pin an older version of pandas in requirements.txt, or run bots on an older Python (PYTHON_BIN in .env).");

    // Listed in requirements.txt itself: pinning it there is the fix.
    const direct = "Collecting pendulum==2.1.2 (from -r requirements.txt (line 2))\nFailed to build pendulum";
    expect(explainPipFailure(direct, {})!.message).toContain("pendulum couldn't be built on this server's Python (there's no ready-made version of it for it). Pin a version");
  });

  it("which Python versions Highrise bots can't install on", () => {
    expect(highrisePythonProblem("3.11")).toBeNull();
    expect(highrisePythonProblem("3.10")).toBeNull();
    expect(highrisePythonProblem(null)).toBeNull();
    expect(highrisePythonProblem("3.12")).toContain("Highrise bots can't install on Python 3.12");
    expect(highrisePythonProblem("3.13")).toBe("Highrise bots can't install on Python 3.13, which this server runs them with: their SDK needs pendulum 2, which doesn't build on Python 3.12 or newer. Set PYTHON_BIN in .env to a Python 3.11.");
  });

  it("proxy addresses are shown without passwords", () => {
    expect(proxyAddress("http://bob:pw@10.0.0.5:3128")).toBe("10.0.0.5:3128");
    expect(proxyAddress("proxy.corp:8080")).toBe("proxy.corp:8080");
    expect(proxyAddress(undefined)).toBeNull();
  });
});

const python = ["python3", "python"].find((p) => spawnSync(p, ["-c", "print(1)"]).status === 0);
const opensslOk = spawnSync("openssl", ["version"]).status === 0;

describe.skipIf(!python)("the package-site check (Status page)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kojy-pkgsite-"));
  const servers: (http.Server | https.Server)[] = [];
  afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });
  const clean = { PATH: process.env.PATH, NO_PROXY: "*", no_proxy: "*" };
  const listen = (s: http.Server | https.Server) => new Promise<number>((r) => { servers.push(s); s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)); });

  it("reachable index: OK", async () => {
    const port = await listen(http.createServer((_q, res) => { res.end("<html>pip</html>"); }));
    const r = await checkPackageSite(python!, { ...clean, PIP_INDEX_URL: `http://127.0.0.1:${port}/simple` });
    expect(r).toMatchObject({ ok: true, problem: null, index: "127.0.0.1" });
    // It also says which Python bots run on, and whether Highrise bots install there.
    const version = spawnSync(python!, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"]).stdout.toString().trim();
    expect(r.python).toBe(version);
    expect(r.pythonProblem).toBe(highrisePythonProblem(version));
  });

  it("an unknown host: the DNS explanation", async () => {
    const r = await checkPackageSite(python!, { ...clean, PIP_INDEX_URL: "https://no-such-host.invalid/simple" });
    expect(r.ok).toBe(false);
    expect(r.problem).toMatch(/^Can't reach no-such-host\.invalid: the bot server can't look up its address/);
  });

  it.skipIf(!opensslOk)("an untrusted certificate: the certificate explanation", async () => {
    const key = path.join(dir, "k.pem"), cert = path.join(dir, "c.pem");
    spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-subj", "/CN=127.0.0.1", "-days", "1"]);
    const { readFileSync } = await import("node:fs");
    const port = await listen(https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_q, res) => { res.end("ok"); }));
    const r = await checkPackageSite(python!, { ...clean, PIP_INDEX_URL: `https://127.0.0.1:${port}/simple` });
    expect(r.ok).toBe(false);
    expect(r.problem).toMatch(/^Can't reach 127\.0\.0\.1: certificate problem\./);
  });

  it("a dead proxy: the proxy explanation", async () => {
    const r = await checkPackageSite(python!, { PATH: process.env.PATH, HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", NO_PROXY: "", no_proxy: "", PIP_INDEX_URL: "https://example.org/simple" });
    expect(r.ok).toBe(false);
    expect(r.problem).toContain("proxy problem");
  });
});
