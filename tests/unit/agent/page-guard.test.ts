/** A page that loses its scripts, stylesheet or import map in one of Kojy's edits: Kojy is told at once. */
import { describe, expect, it } from "vitest";
import { pageGuard } from "../../../apps/runner/src/agent/pageGuard.js";

const PAGE = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="style.css?v=3">
<link rel="icon" href="icon.png">
<script type="importmap">{"imports":{"three":"./lib/three.js"}}</script>
</head><body><!-- <script src="old.js"></script> --><script type="module" src='app.js?v=3'></script></body></html>`;

describe("pageGuard", () => {
  it("names the import map when a rewrite leaves it out", () => {
    const note = pageGuard("index.html", PAGE, PAGE.replace(/<script type="importmap">.*?<\/script>/, ""));
    expect(note).toMatch(/import map/);
    expect(note).not.toMatch(/app\.js|style\.css/);
  });
  it("names a dropped script, stylesheet and viewport tag", () => {
    const note = pageGuard("templates/index.html", PAGE, "<!doctype html><p>new page</p>");
    for (const what of ["app.js?v=3", "style.css?v=3", "viewport", "import map"]) expect(note).toContain(what);
    expect(note).not.toMatch(/old\.js|icon\.png/); // was only a comment; not something the page needs
  });
  it("says nothing for a new version number, moved tags, other files or a new page", () => {
    expect(pageGuard("index.html", PAGE, PAGE.replaceAll("v=3", "v=4"))).toBe("");
    expect(pageGuard("index.html", PAGE, PAGE.replace("</body>", "<p>more</p></body>"))).toBe("");
    expect(pageGuard("bot.py", PAGE, "")).toBe("");
    expect(pageGuard("index.html", "", PAGE)).toBe("");
  });
});
