import { describe, expect, it } from "vitest";
import { BLOCKED_V4, dnsRules, egressReport, initEgress, parseAllow, refusedCounts, resolvers } from "../../apps/runner/src/egress.js";
import { limitArgs, BOT_LIMITS } from "../../apps/runner/src/sandbox.js";
import { projectOfUid, refusalIncreases } from "../../apps/runner/src/egressWatch.js";

describe("egress firewall helpers (security S0)", () => {
  it("lets DNS through to a resolver, also after Docker rewrites its port", () => {
    const rules = dnsRules("127.0.0.11").map((r) => r.join(" "));
    expect(rules).toContain("-d 127.0.0.11 -p udp --dport 53 -j ACCEPT");
    expect(rules).toContain("-p udp -m conntrack --ctorigdst 127.0.0.11 --ctorigdstport 53 -j ACCEPT");
    expect(rules).toContain("-p tcp -m conntrack --ctorigdst 127.0.0.11 --ctorigdstport 53 -j ACCEPT");
    // Only lookups first sent to the resolver's port 53: nothing else on loopback.
    expect(rules.every((r) => r.includes("127.0.0.11") && r.includes("53"))).toBe(true);
  });

  it("reads IPv4 resolvers from resolv.conf", () => {
    expect(resolvers("# x\nnameserver 10.0.0.2\nnameserver fe80::1\n  nameserver 1.1.1.1\nsearch local\n")).toEqual(["10.0.0.2", "1.1.1.1"]);
  });

  it("parses the allow list and skips bad entries", () => {
    expect(parseAllow("10.0.0.5:2333, 192.168.1.0/24 lavalink:2333,,1.2.3.4")).toEqual([
      { ip: "10.0.0.5", port: 2333 }, { ip: "192.168.1.0/24" }, { ip: "1.2.3.4" },
    ]);
  });

  it("blocks loopback, private, carrier-grade NAT and metadata ranges", () => {
    for (const net of ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16"]) {
      expect(BLOCKED_V4).toContain(net);
    }
  });

  it("stays off (and says why) when the sandbox is off", () => {
    const r = initEgress(false);
    expect(r.enabled).toBe(false);
    expect(r.reason).toMatch(/sandbox is off/);
    expect(egressReport().enabled).toBe(false);
    expect(refusedCounts().size).toBe(0);
  });

  it("counts only new refusals, even after a counter reset", () => {
    const before = new Map([[20001, 5], [20002, 9]]);
    const now = new Map([[20001, 8], [20002, 2], [20003, 0], [20004, 4]]);
    expect([...refusalIncreases(before, now)]).toEqual([[20001, 3], [20002, 2], [20004, 4]]);
  });

  it("maps a sandbox uid back to its project", () => {
    expect(projectOfUid(20007)).toBe(7);
    expect(projectOfUid(20000)).toBeNull();
    expect(projectOfUid(1000)).toBeNull();
  });
});

describe("per-bot caps (security S0)", () => {
  it("starts every bot process under prlimit and nice", () => {
    const a = limitArgs();
    expect(a[0]).toBe("prlimit");
    expect(a).toContain(`--nproc=${BOT_LIMITS.procs}`);
    expect(a).toContain(`--nofile=${BOT_LIMITS.files}`);
    expect(a).toContain(`--fsize=${BOT_LIMITS.fileMb * 1024 * 1024}`);
    expect(a).toContain("--core=0");
    expect(a.slice(a.indexOf("--") + 1)).toEqual(["nice", "-n", String(BOT_LIMITS.nice)]);
  });
});

describe("services bots may reach (security S0)", () => {
  it("opens the Lavalink host and port", async () => {
    const { serviceTargets } = await import("../../apps/runner/src/egress.js");
    expect(serviceTargets({ LAVALINK_URL: "http://lavalink:2333" })).toEqual([{ host: "lavalink", port: 2333 }]);
    expect(serviceTargets({ LAVALINK_URL: "https://music.example.com" })).toEqual([{ host: "music.example.com", port: 443 }]);
    expect(serviceTargets({})).toEqual([]);
    expect(serviceTargets({ LAVALINK_URL: "not a url" })).toEqual([]);
  });

  it("also opens the server's own proxy and package mirror", async () => {
    const { serviceTargets } = await import("../../apps/runner/src/egress.js");
    expect(serviceTargets({ HTTPS_PROXY: "http://127.0.0.1:3128", HTTP_PROXY: "http://127.0.0.1:3128", PIP_INDEX_URL: "https://pypi.internal:8443/simple" }))
      .toEqual([{ host: "127.0.0.1", port: 3128 }, { host: "pypi.internal", port: 8443 }]);
  });
});
