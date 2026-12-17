/**
 * Making a video's frames can fail after ffmpeg has stopped (the browser is
 * closed by then). That failure must come back as an answer, never escape:
 * an unhandled rejection ended the whole runner, and every bot with it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ffmpeg } from "../../../apps/runner/src/agent/media.js";

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };
const BIN = process.env.FFMPEG_BIN;

afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  if (BIN === undefined) delete process.env.FFMPEG_BIN; else process.env.FFMPEG_BIN = BIN;
});

async function* failingFrames(after: number): AsyncGenerator<Buffer> {
  for (let i = 0; ; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if (i >= after) throw new Error("page.evaluate: Target page, context or browser has been closed");
    yield Buffer.alloc(1024);
  }
}

const settle = () => new Promise((r) => setTimeout(r, 300));

describe("feeding frames to ffmpeg", () => {
  it("ffmpeg missing: the render fails with a message and nothing escapes", async () => {
    process.on("unhandledRejection", onUnhandled);
    process.env.FFMPEG_BIN = "/nonexistent/ffmpeg-for-test";
    await expect(ffmpeg(["-f", "null", "-"], { input: failingFrames(1), timeoutMs: 10_000 })).rejects.toThrow(/ffmpeg isn't available/);
    await settle();
    expect(unhandled).toEqual([]);
  });

  it("ffmpeg exits early: the frames stop and nothing escapes", async () => {
    process.on("unhandledRejection", onUnhandled);
    process.env.FFMPEG_BIN = "false"; // exits at once with code 1
    await expect(ffmpeg([], { input: failingFrames(2), timeoutMs: 10_000 })).rejects.toThrow(/ffmpeg failed/);
    await settle();
    expect(unhandled).toEqual([]);
  });

  it("the frames fail while ffmpeg still runs: the render fails with that reason", async () => {
    process.on("unhandledRejection", onUnhandled);
    // A stand-in that, like ffmpeg reading frames, takes its input until it closes.
    const fake = path.join(mkdtempSync(path.join(os.tmpdir(), "kojy-ff-")), "ffmpeg");
    writeFileSync(fake, "#!/bin/sh\ncat > /dev/null\n");
    chmodSync(fake, 0o755);
    process.env.FFMPEG_BIN = fake;
    await expect(ffmpeg([], { input: failingFrames(2), timeoutMs: 10_000 })).rejects.toThrow(/Making the video's frames failed: .*browser has been closed/);
    await settle();
    expect(unhandled).toEqual([]);
  });
});
