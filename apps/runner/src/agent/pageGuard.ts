/**
 * Says so when a change to a web page drops something the page can't work
 * without: a script, a stylesheet, or its import map. Kojy rewrote a page
 * once and left out the import map: every tool on it stopped loading, while
 * the file itself looked fine. Only a note: taking one out can be meant.
 * OWNERSHIP: apps/runner/src/agent
 */

const PAGE = /\.(?:html?|j2|jinja2?|ejs|hbs)$/i;
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
};
/** The same file with another ?v= is still there. */
const plain = (address: string): string => address.replace(/[?#].*$/, "");

/** What a page loads: how to say it, by a key that stays the same when only its version changes. */
function loads(html: string): Map<string, string> {
  const out = new Map<string, string>();
  const live = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const [tag] of live.matchAll(/<script\b[^>]*>/gi)) {
    const src = attr(tag, "src");
    if (src) out.set(`script ${plain(src)}`, `the script ${src}`);
    else if (attr(tag, "type")?.toLowerCase() === "importmap") out.set("importmap", "the import map (<script type=\"importmap\">), which tells the page where its modules are");
  }
  for (const [tag] of live.matchAll(/<link\b[^>]*>/gi)) {
    const href = attr(tag, "href");
    if (href && /\bstylesheet\b/i.test(attr(tag, "rel") ?? "")) out.set(`style ${plain(href)}`, `the stylesheet ${href}`);
  }
  if (/<meta\b[^>]*\bname\s*=\s*["']?viewport/i.test(live)) out.set("viewport", "the viewport tag (without it the page is tiny on phones)");
  return out;
}

/** A note for Kojy, or "" when nothing the page loads went missing. */
export function pageGuard(rel: string, before: string, after: string): string {
  if (!PAGE.test(rel) || !before) return "";
  const now = loads(after);
  const gone = [...loads(before)].filter(([key]) => !now.has(key)).map(([, what]) => what);
  if (!gone.length) return "";
  return `\n⚠️ This took out of the page: ${gone.slice(0, 8).join("; ")}${gone.length > 8 ? `; and ${gone.length - 8} more` : ""}. If you didn't mean to, put ${gone.length === 1 ? "it" : "them"} back now, and open the page (check_page) before saying it's done.`;
}
