/**
 * One rule for arbitrary commands: the Shell, Kojy's run_command and
 * run_python run with the sandbox, or when the owner turned it off on
 * purpose (RUNNER_SANDBOX=off) — never silently as the runner's own user.
 */
import { describe, expect, it, vi } from "vitest";

async function sandboxWith(env: Record<string, string | undefined>) {
  const before = { ...process.env };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  vi.resetModules();
  try { return await import("../../../apps/runner/src/sandbox.js"); } finally { process.env = before; }
}

describe("the sandbox rule for commands", () => {
  it("auto mode with no working sandbox: refused, with the reason", async () => {
    const s = await sandboxWith({ RUNNER_SANDBOX: "auto", RUNNER_SANDBOX_HELPER: "/nonexistent/helper", RUNNER_TERMINAL_UNSANDBOXED: undefined });
    s.initSandbox([]);
    const r = s.unsandboxedCommandsAllowed();
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/sandbox isn't working.*helper \/nonexistent\/helper not found/);
    expect(s.sandboxReport()).toMatchObject({ enabled: false, mode: "auto", commandsAllowed: false });
  });

  it("RUNNER_SANDBOX=off: the owner allowed it on purpose", async () => {
    const s = await sandboxWith({ RUNNER_SANDBOX: "off", RUNNER_TERMINAL_UNSANDBOXED: undefined });
    s.initSandbox([]);
    expect(s.unsandboxedCommandsAllowed()).toEqual({ ok: true, reason: expect.stringContaining("RUNNER_SANDBOX=off") });
    expect(s.sandboxReport()).toMatchObject({ enabled: false, mode: "off", commandsAllowed: true });
  });

  it("run_command and run_python refuse without the sandbox, and say what to use instead", async () => {
    const before = { ...process.env };
    Object.assign(process.env, { RUNNER_SANDBOX: "auto", RUNNER_SANDBOX_HELPER: "/nonexistent/helper" });
    delete process.env.RUNNER_TERMINAL_UNSANDBOXED;
    vi.resetModules();
    const tools = await import("../../../apps/runner/src/agent/tools.js");
    process.env = before;
    const ctx = { db: {} as never, supervisor: {} as never, project: { id: 1, uuid: "00000000-0000-4000-8000-000000000001", orgId: 1, entrypoint: "" } as never, snapshotted: false, changedFiles: new Set<string>() };
    for (const [tool, args] of [["run_command", { command: "id" }], ["run_python", { code: "print(1)" }]] as const) {
      const r = await tools.runTool(tool, args, ctx);
      expect(r.ok).toBe(false);
      expect(r.summary).toBe("Commands refused: no sandbox");
      expect(r.output).toContain("check_code");
    }
  });
});
