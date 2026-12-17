import http from "node:http";
import net from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect, afterAll } from "vitest";
import { imageInfo } from "../../../apps/runner/src/agent/media.js";
import { fetchImage, imageRefs, mainImageOf } from "../../../apps/runner/src/agent/imageTools.js";
import { planRender } from "../../../apps/runner/src/agent/videoTools.js";
import { DIRECTIONS, describeDirection, pickDirection } from "../../../apps/runner/src/agent/designTools.js";
import { describeInspection } from "../../../apps/runner/src/agent/pageTools.js";
import { licenseAdvice, parseRepo } from "../../../apps/runner/src/agent/githubTools.js";
import { startEgressProxy, startStaticServer } from "../../../apps/runner/src/agent/browser.js";
import { toolsForStep } from "../../../apps/runner/src/agent/turns.js";
import type { ChatMessage } from "../../../apps/runner/src/agent/groq.js";
import { groupsFor } from "../../../apps/runner/src/agent/toolsets.js";
import { TOOL_SPECS } from "../../../apps/runner/src/agent/toolSpecs.js";
import { checkMediaLink, signMediaLink } from "../../../packages/shared/src/crypto/mediaToken.js";

// A 1×1 PNG, a 2×3 GIF, and a JPEG header with a size.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAgADAIAAAP///wAAACH5BAEAAAAALAAAAAACAAMAAAIDBAUAOw==", "base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0"), Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 20, 0, 30, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.from([0xff, 0xd9])]);

describe("image sniffing", () => {
  it("knows images by their bytes", () => {
    expect(imageInfo(PNG)).toMatchObject({ type: "png", width: 1, height: 1 });
    expect(imageInfo(GIF)).toMatchObject({ type: "gif", width: 2, height: 3 });
    expect(imageInfo(JPEG)).toMatchObject({ type: "jpeg", width: 30, height: 20 });
    expect(imageInfo(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>"))).toMatchObject({ type: "svg" });
  });
  it("refuses pages, text and scripted SVG", () => {
    expect(imageInfo(Buffer.from("<!doctype html><html><body>Access denied</body></html>"))).toBeNull();
    expect(imageInfo(Buffer.from("just some text, long enough to count"))).toBeNull();
    expect(imageInfo(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))).toBeNull();
  });
});

describe("fetching images like a browser", () => {
  const server = http.createServer((req, res) => {
    const u = req.url ?? "";
    if (u === "/hotlink.png") { if (req.headers.referer) { res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); } else { res.writeHead(403); res.end("no hotlinking"); } return; }
    if (u === "/page") { res.writeHead(200, { "content-type": "text/html" }); res.end(`<html><head><meta property="og:image" content="/real.gif"></head></html>`); return; }
    if (u === "/real.gif") { res.writeHead(200, { "content-type": "image/gif" }); res.end(GIF); return; }
    if (u === "/redirect") { res.writeHead(302, { location: "/real.gif" }); res.end(); return; }
    if (u === "/fake.jpg") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end("<html>Please log in to see this picture, thanks for visiting</html>"); return; }
    res.writeHead(404); res.end();
  });
  const ready = new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as net.AddressInfo).port)));
  afterAll(() => { server.close(); });
  const allow = () => true, open = () => null; // tests talk to 127.0.0.1 on a random port

  it("retries with a Referer when hot-linking is blocked", async () => {
    const port = await ready;
    const got = await fetchImage(`http://127.0.0.1:${port}/hotlink.png`, allow, open);
    expect(got).toMatchObject({ type: "png", width: 1, height: 1 });
  });
  it("follows redirects and takes a page's main picture when given a page", async () => {
    const port = await ready;
    expect(await fetchImage(`http://127.0.0.1:${port}/redirect`, allow, open)).toMatchObject({ type: "gif", width: 2, height: 3 });
    expect(await fetchImage(`http://127.0.0.1:${port}/page`, allow, open)).toMatchObject({ type: "gif" });
  });
  it("refuses an error page dressed up as a picture, and says why", async () => {
    const port = await ready;
    await expect(fetchImage(`http://127.0.0.1:${port}/fake.jpg`, allow, open)).rejects.toThrow(/isn't an image|web page/);
    await expect(fetchImage(`http://127.0.0.1:${port}/nothing.png`, allow, open)).rejects.toThrow(/404|gone/);
  });
  it("is public-only by default", async () => {
    await expect(fetchImage("http://127.0.0.1/a.png")).rejects.toThrow(/private|public/i);
    await expect(fetchImage("http://169.254.169.254/latest")).rejects.toThrow(/private|public/i);
    await expect(fetchImage("http://127.0.0.1:1/a.png")).rejects.toThrow(/ports|private/i);
  });
});

describe("what a page's main picture is", () => {
  it("prefers og:image, resolves it against the page", () => {
    expect(mainImageOf(`<meta property="og:image" content="/img/a.jpg?x=1&amp;y=2">`, "https://site.test/blog/post")).toBe("https://site.test/img/a.jpg?x=1&y=2");
    expect(mainImageOf(`<meta content="https://c.test/t.png" name="twitter:image">`, "https://site.test/")).toBe("https://c.test/t.png");
    expect(mainImageOf(`<img src="cat.webp">`, "https://site.test/a/")).toBe("https://site.test/a/cat.webp");
    expect(mainImageOf(`<p>nothing</p>`, "https://site.test/")).toBeNull();
  });
});

describe("pictures a page uses", () => {
  it("finds img, srcset, css url() and og:image; skips data URIs and templates", () => {
    const html = `<img src="a.png">\n<img srcset="b.jpg 1x, c.jpg 2x">\n<div style="background:url('d.webp')"></div>\n<meta property="og:image" content="https://x.test/e.png">\n<img src="data:image/png;base64,AAA">\n<img src="{{ item.img }}">\n<a href="page.html">`;
    expect(imageRefs("index.html", html).map((r) => r.ref)).toEqual(["a.png", "b.jpg", "c.jpg", "d.webp", "https://x.test/e.png"]);
    expect(imageRefs("index.html", html)[1]).toMatchObject({ line: 2 });
  });
});

describe("browser safety", () => {
  it("serves a project's files and nothing outside it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kojy-site-"));
    mkdirSync(path.join(dir, "css"));
    writeFileSync(path.join(dir, "index.html"), "<h1>hi</h1>");
    writeFileSync(path.join(dir, "css/a.css"), "a{}");
    writeFileSync(path.join(path.dirname(dir), "secret-outside.txt"), "nope");
    const s = await startStaticServer(dir);
    try {
      const get = async (p: string) => { const r = await fetch(`http://127.0.0.1:${s.port}${p}`); return [r.status, await r.text(), r.headers.get("content-type")] as const; };
      expect(await get("/")).toEqual([200, "<h1>hi</h1>", "text/html; charset=utf-8"]);
      expect((await get("/css/a.css"))[0]).toBe(200);
      expect((await get("/missing"))[0]).toBe(404);
      expect((await get("/..%2fsecret-outside.txt"))[0]).not.toBe(200);
      expect((await get("/%2e%2e/secret-outside.txt"))[0]).not.toBe(200);
    } finally { s.close(); }
  });

  it("the browser's proxy only reaches ports it was given, and never private addresses", async () => {
    const target = http.createServer((_, res) => res.end("allowed")); await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()));
    const other = http.createServer((_, res) => res.end("runner-internal")); await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
    const ok = (target.address() as net.AddressInfo).port, no = (other.address() as net.AddressInfo).port;
    const proxy = await startEgressProxy(new Set([ok]));
    const via = (url: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const u = new URL(url);
      http.get({ host: "127.0.0.1", port: proxy.port, path: url, headers: { host: u.host } }, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => resolve({ status: r.statusCode!, body: b })); }).on("error", reject);
    });
    const connect = (hostport: string) => new Promise<string>((resolve) => {
      const sock = net.connect(proxy.port, "127.0.0.1", () => sock.write(`CONNECT ${hostport} HTTP/1.1\r\nHost: ${hostport}\r\n\r\n`));
      sock.once("data", (d) => { resolve(d.toString().split("\r\n")[0]!); sock.destroy(); });
    });
    try {
      expect(await via(`http://127.0.0.1:${ok}/`)).toEqual({ status: 200, body: "allowed" });
      expect((await via(`http://127.0.0.1:${no}/`)).status).toBe(403);
      expect((await via(`http://localhost:${no}/`)).status).toBe(403);
      expect((await via(`http://10.0.0.5/`)).status).toBe(403);
      expect((await via(`http://169.254.169.254/latest/meta-data/`)).status).toBe(403);
      expect(await connect(`127.0.0.1:${no}`)).toMatch(/403/);
      expect(await connect(`192.168.1.1:443`)).toMatch(/403/);
      expect(await connect(`example.com:8080`)).toMatch(/403/);
      expect(proxy.blocked.length).toBeGreaterThanOrEqual(6);
    } finally { proxy.close(); target.close(); other.close(); }
  });
});

describe("video plans", () => {
  it("defaults to a full-HD 30 fps render of the scene's own length", () => {
    expect(planRender({ sceneSeconds: 6 })).toEqual({ width: 1920, height: 1080, fps: 30, seconds: 6, sub: 1, frames: 180 });
  });
  it("makes drafts small and fast, and blur only for short renders", () => {
    expect(planRender({ preview: true, sceneSeconds: 6 })).toMatchObject({ width: 960, height: 540, fps: 24 });
    expect(planRender({ blur: true, seconds: 10 })).toMatchObject({ sub: 3 });
    expect(planRender({ blur: true, seconds: 30 })).toMatchObject({ sub: 1 });
  });
  it("keeps sizes even and within limits", () => {
    expect(planRender({ width: 1081, height: 1921 })).toMatchObject({ width: 1082, height: 1922 });
    expect(planRender({ width: 3840, height: 2160 })).toHaveProperty("error");
    expect(planRender({ seconds: 600 })).toMatchObject({ seconds: 60 });
    expect(planRender({ seconds: 60, fps: 60 })).toHaveProperty("error");
  });
});

describe("design directions", () => {
  it("matches the topic and varies when nothing matches", () => {
    expect(pickDirection("luxury hotel in Paris").id).toBe("luxe");
    expect(pickDirection("SaaS dashboard for developers", "dark").id).toBe("aurora-dark");
    expect(pickDirection("portfolio for a photographer").id).toBe("editorial");
    expect(pickDirection("bakery", "", "bento-soft").id).not.toBe("bento-soft");
  });
  it("gives a complete brief with real fonts, colours and the checklist", () => {
    for (const d of DIRECTIONS) {
      const t = describeDirection(d);
      expect(t).toContain("fonts.googleapis.com");
      expect(t).toContain("--accent");
      expect(t).toContain("CRAFT CHECKLIST");
      expect(Object.values(d.colors).every((c) => /^#[0-9a-f]{6}$|^rgba\(/i.test(c))).toBe(true);
    }
  });
});

describe("page check wording", () => {
  const base = { title: "T", lang: "en", viewport: true, h1: 1, overflowX: 0, height: 900, images: [], lowContrast: 0, worstContrast: [], tinyText: 0, smallTargets: 0, bodyFont: "Inter", headingFont: "Fraunces", loadedFonts: ["Inter"], noAlt: 0, sections: 3 };
  it("says all clear only when it is", () => {
    expect(describeInspection(base, "desktop", { console: [], failed: [] })).toMatch(/^✓ No problems/);
  });
  it("lists broken images, sideways scroll and contrast first", () => {
    const out = describeInspection({ ...base, overflowX: 1200, images: [{ src: "https://x.test/a.jpg", ok: false, alt: true, w: 0 }], lowContrast: 2, worstContrast: [{ ratio: 1.8, text: "Buy", tag: "a" }] }, "mobile", { console: ["boom"], failed: [] });
    expect(out).toMatch(/1 of 1 images did NOT load/);
    expect(out).toMatch(/scrolls sideways/);
    expect(out).toMatch(/"Buy" 1.8:1/);
    expect(out).toMatch(/Console errors: boom/);
  });
});

describe("GitHub helpers", () => {
  it("reads repository names and URLs", () => {
    expect(parseRepo("anthropics/skills")).toEqual({ owner: "anthropics", name: "skills" });
    expect(parseRepo("https://github.com/a/b.git")).toEqual({ owner: "a", name: "b" });
    expect(parseRepo("https://github.com/a/b/blob/main/src/x.ts")).toEqual({ owner: "a", name: "b", ref: "main", path: "src/x.ts" });
    expect(parseRepo("not a repo")).toBeNull();
  });
  it("tells which licences allow copying", () => {
    expect(licenseAdvice("MIT")).toMatch(/adapt/);
    expect(licenseAdvice("AGPL-3.0")).toMatch(/ideas/);
    expect(licenseAdvice(null)).toMatch(/IDEAS only/);
  });
});

describe("signed media links", () => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  const uuid = "11111111-1111-1111-1111-111111111111";
  const parts = (q: string) => Object.fromEntries(new URLSearchParams(q));
  it("accepts its own link and nothing else", () => {
    const q = parts(signMediaLink(uuid, "kojy_media/a.png"));
    expect(checkMediaLink(uuid, q.p!, q.exp, q.sig)).toBe(true);
    expect(checkMediaLink(uuid, "kojy_media/b.png", q.exp, q.sig)).toBe(false);
    expect(checkMediaLink("22222222-2222-2222-2222-222222222222", q.p!, q.exp, q.sig)).toBe(false);
    expect(checkMediaLink(uuid, q.p!, q.exp, "0".repeat(64))).toBe(false);
  });
  it("expires", () => {
    const q = parts(signMediaLink(uuid, "a.mp4", 60, Date.now() - 120_000));
    expect(checkMediaLink(uuid, q.p!, q.exp, q.sig)).toBe(false);
  });
});

describe("tools are offered when the request is about them", () => {
  it("loads the design, video and github groups by words", () => {
    expect(groupsFor("make me a landing page website for my bakery")).toContain("design");
    expect(groupsFor("make a 15 second promo video")).toContain("video");
    expect(groupsFor("look at github for a similar economy bot")).toContain("github");
    expect(groupsFor("fix the crash in on_chat")).not.toContain("video");
  });
  it("brings view_image whenever a picture is in the conversation (new or earlier)", () => {
    const names = (h: ChatMessage[]) => toolsForStep(TOOL_SPECS, h, new Set(), "program").map((t) => t.function.name);
    expect(names([{ role: "user", content: "fix the bug" }])).not.toContain("view_image");
    expect(names([{ role: "user", content: "see this", images: ["data:image/png;base64,AAAA"] }])).toContain("view_image");
    expect(names([{ role: "user", content: "x\n\n(📷 shot.png was attached here earlier.)" }])).toContain("view_image");
    expect(names([{ role: "user", content: "(see the attached file)" }])).toContain("view_image");
  });
  it("defines every tool the groups name", () => {
    const names = new Set(TOOL_SPECS.map((t) => t.function.name));
    for (const t of ["screenshot", "record_page", "render_video", "video_kit", "video_frames", "design_direction", "image_search", "download_image", "view_image", "check_images", "github_search", "github_read"]) expect(names.has(t)).toBe(true);
  });
});
