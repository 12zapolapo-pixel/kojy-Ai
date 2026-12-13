#!/usr/bin/env node
// Step 42: a size budget for the website, run after `pnpm build`.
// What every visitor downloads first, and the Studio page, must stay small;
// the code editor and the charts load only when they're opened.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const dist = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../apps/web/dist");
const KB = 1024;
const BUDGET = {
  first: 420 * KB,  // index.html's script and modulepreloads (uncompressed)
  studio: 750 * KB, // the Studio page's own chunk
};

const html = readFileSync(path.join(dist, "index.html"), "utf8");
const first = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
const size = (f) => statSync(path.join(dist, f)).size;
const firstBytes = first.reduce((n, f) => n + size(f), 0);
const studio = readdirSync(path.join(dist, "assets")).find((f) => /^StudioPage-.*\.js$/.test(f));
const studioBytes = studio ? size(`assets/${studio}`) : 0;

const rows = [
  ["First load", firstBytes, BUDGET.first],
  ["Studio page", studioBytes, BUDGET.studio],
];
let over = false;
for (const [name, bytes, budget] of rows) {
  const ok = bytes <= budget;
  over ||= !ok;
  console.log(`${ok ? "ok  " : "OVER"} ${name}: ${(bytes / KB).toFixed(0)} KB (budget ${(budget / KB).toFixed(0)} KB)`);
}
if (over) {
  console.error("The website got heavier than its budget. Load the new heavy part lazily (React.lazy / import()), or raise the budget in scripts/check-bundle.mjs if it's worth it.");
  process.exit(1);
}
