/**
 * The video kit v2 (anime.js 4 + shots, parallax, bending cloth, particles,
 * speed lines) and video_frames. The starter scene is rendered in a real
 * Chromium (skipped where there is none) to prove it is driven by time alone.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import { frameTimes, kitJs, sceneHtml } from "../../../apps/runner/src/agent/videoTools.js";
import { chromiumPath } from "../../../apps/runner/src/agent/browser.js";

describe("video_frames' moments", () => {
  it("uses the given times, sorted, inside the scene, at most 12", () => {
    expect(frameTimes([3, 0.5, 3, 99, -1], undefined, 8)).toEqual([0, 0.5, 3, 8]);
    expect(frameTimes(Array.from({ length: 20 }, (_, i) => i * 0.1), undefined, 8)).toHaveLength(12);
  });
  it("spreads `count` frames (default 8) over the scene", () => {
    expect(frameTimes(undefined, undefined, 8)).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5]);
    expect(frameTimes(undefined, 4, 2)).toEqual([0.25, 0.75, 1.25, 1.75]);
    expect(frameTimes(undefined, 50, 6)).toHaveLength(12);
  });
});

describe("the kit's files", () => {
  it("are on the server and the starter loads anime.js before the kit", () => {
    const scene = sceneHtml();
    expect(kitJs()).toMatch(/window\.kit = \{/);
    expect(scene.indexOf('src="anime.min.js"')).toBeGreaterThan(0);
    expect(scene.indexOf('src="anime.min.js"')).toBeLessThan(scene.indexOf('src="kit.js"'));
    expect(scene).not.toMatch(/setTimeout|requestAnimationFrame|Date\.now/);
  });
});

const exe = chromiumPath();
describe.skipIf(!exe)("the starter scene in a browser", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kojy-videokit-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("is drawn from time alone: shots, transitions, a bending flag and the end card", async () => {
    mkdirSync(path.join(dir, "video"));
    // No network in tests: drop the Google Fonts link.
    writeFileSync(path.join(dir, "video/scene.html"), sceneHtml().replace(/<link[^>]+fonts[^>]*>/g, ""));
    writeFileSync(path.join(dir, "video/kit.js"), kitJs());
    const pkg = createRequire(path.resolve("apps/runner/package.json")).resolve("animejs/package.json");
    writeFileSync(path.join(dir, "video/anime.min.js"), readFileSync(path.join(path.dirname(pkg), "dist/bundles/anime.umd.min.js")));

    // playwright-core belongs to the runner.
    const { chromium } = createRequire(path.resolve("apps/runner/package.json"))("playwright-core") as typeof import("playwright-core");
    const browser = await chromium.launch({ executablePath: exe!, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${path.join(dir, "video/scene.html")}`);
      await page.evaluate("window.__ready");
      const at = (t: number) => page.evaluate(async (t) => {
        await (window as unknown as { __seek: (t: number) => Promise<void> }).__seek(t);
        const vis = (id: string) => getComputedStyle(document.getElementById(id)!).visibility === "visible" && Number(getComputedStyle(document.getElementById(id)!).opacity) > 0.5;
        return {
          s1: vis("s1"), s2: vis("s2"), s3: vis("s3"),
          flag: document.getElementById("flag")!.getAttribute("d") ?? "",
          petals: document.querySelectorAll("#s2-fx > div").length,
          title: Number(getComputedStyle(document.querySelector("#title .c")!).opacity),
        };
      }, t);
      expect(await page.evaluate("window.__duration")).toBe(8);
      const a = await at(1), b = await at(3.5), c = await at(4.2), d = await at(7.6);
      expect([a.s1, a.s2, a.s3]).toEqual([true, false, false]);
      expect([b.s1, b.s2, b.s3]).toEqual([false, true, false]);
      expect([d.s1, d.s2, d.s3]).toEqual([false, false, true]);
      expect(b.flag).toMatch(/^M[\d.-]+,[\d.-]+ Q/);
      expect(c.flag).not.toBe(b.flag); // the flag moves
      expect(b.petals).toBe(46);
      expect(a.title).toBe(0); // the end card's words aren't shown early…
      expect(d.title).toBeGreaterThan(0.99); // …and are revealed by the anime.js timeline
      // Same time, same frame: seeking back gives the identical drawing.
      expect((await at(3.5)).flag).toBe(b.flag);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
