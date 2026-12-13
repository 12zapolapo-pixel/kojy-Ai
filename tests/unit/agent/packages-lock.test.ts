import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lockLines, lockText, usableLock, writeLock } from "../../../apps/runner/src/lockfile.js";
import { versionChanges } from "../../../apps/runner/src/agent/tools.js";
import { installedPackages, packageVulns, safeVersion } from "../../../apps/runner/src/agent/pkgSecurity.js";
import { withVulns } from "../../../apps/runner/src/agent/report.js";
import { makeSection } from "@kojyai/shared/projects";

const FREEZE = "requests==2.19.0\nDiscord.py==2.3.2\npip==24.0\n-e git+https://x/y#egg=z\nfoo @ file:///tmp/foo\naiohttp==3.9.1\n";
const HASH = "a".repeat(64);

describe("locked versions", () => {
  it("keeps only pinned packages, sorted, without pip/setuptools or local ones", () => {
    expect(lockLines(FREEZE)).toEqual(["aiohttp==3.9.1", "Discord.py==2.3.2", "requests==2.19.0"]);
  });
  it("is used only while the requirements are the ones it was saved for", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lock-"));
    expect(usableLock(dir, HASH)).toBeNull();
    expect(writeLock(dir, HASH, FREEZE)).toBe(3);
    expect(usableLock(dir, HASH)).toBe(path.join(dir, "requirements.lock"));
    expect(usableLock(dir, "b".repeat(64))).toBeNull();
    expect(lockText(HASH, FREEZE)).toMatch(/^# KojyAI lock a{64} /);
  });
  it("lists what an update changed", () => {
    expect(versionChanges(FREEZE, "requests==2.32.4\nDiscord.py==2.3.2\naiohttp==3.9.1\nyarl==1.9.4\n")).toEqual(["requests 2.19.0 → 2.32.4", "yarl 1.9.4 (new)"]);
  });
});

describe("security problems in packages", () => {
  const venv = mkdtempSync(path.join(tmpdir(), "venv-"));
  const sp = path.join(venv, "lib", "python3.11", "site-packages");
  mkdirSync(path.join(sp, "requests-2.19.0.dist-info"), { recursive: true });
  mkdirSync(path.join(sp, "aiohttp-3.9.1.dist-info"), { recursive: true });
  mkdirSync(path.join(sp, "pip-24.0.dist-info"), { recursive: true });

  it("reads the installed versions", () => {
    expect([...installedPackages(venv)]).toEqual(expect.arrayContaining([["requests", "2.19.0"], ["aiohttp", "3.9.1"]]));
    expect(installedPackages(venv).has("pip")).toBe(false);
  });

  it("asks PyPI about each version and names the safe one", async () => {
    const fake = (async (url: string) => {
      const vulns = String(url).includes("/requests/2.19.0/") ? [
        { id: "PYSEC-2018-28", aliases: ["CVE-2018-18074"], fixed_in: ["2.20.0"], summary: "leaks auth" },
        { id: "GHSA-x", aliases: [], fixed_in: ["2.31.0"], details: "proxy" },
      ] : [];
      return new Response(JSON.stringify({ vulnerabilities: vulns }), { status: 200 });
    }) as typeof fetch;
    const r = await packageVulns(venv, fake);
    expect(r.checked).toBe(true);
    expect(r.found.map((p) => p.name)).toEqual(["requests"]);
    expect(safeVersion(r.found[0]!)).toBe("2.31.0");
    const section = withVulns(makeSection("packages", "1 in requirements.txt", []), r);
    expect(section.lines[0]?.text).toContain("requests 2.19.0 has 2 known security problems (CVE-2018-18074, GHSA-x): 2.31.0 or newer is safe");
  });

  it("claims nothing when PyPI can't be reached", async () => {
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const v2 = mkdtempSync(path.join(tmpdir(), "venv-"));
    mkdirSync(path.join(v2, "lib", "python3.11", "site-packages", "flask-0.5.dist-info"), { recursive: true });
    expect(await packageVulns(v2, down)).toEqual({ checked: false, found: [] });
  });
});
