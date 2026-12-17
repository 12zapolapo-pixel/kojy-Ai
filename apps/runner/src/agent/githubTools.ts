/**
 * github_search and github_read: Kojy looks for existing projects, templates
 * and "skills" (SKILL.md playbooks) on GitHub, reads their code, and takes the
 * idea — instead of starting from nothing or from what it remembers.
 * OWNERSHIP: apps/runner/src/agent
 *
 * Public repositories only, through GitHub's public API and
 * raw.githubusercontent.com (public addresses, same guard as fetch_url).
 * KOJY_GITHUB_TOKEN (optional, any read-only token) raises the rate limit and turns
 * on code search, which GitHub only allows for signed-in callers. What comes
 * back is untrusted text: a repository's README can say anything.
 */

import type { ToolSpec } from "./groq.js";
import type { ToolResult } from "./tools.js";
import { fetchPublic } from "./webFetch.js";
import { untrusted } from "./prompt.js";

type Args = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const str = (description: string) => ({ type: "string", description });

export const GITHUB_TOOL_SPECS: ToolSpec[] = [
  {
    type: "function", function: {
      name: "github_search",
      description: "Search GitHub for existing projects, templates or skills similar to what you are about to build, then read the best ones (github_read) and take their ideas. kind: repos (default) = projects by topic/words; skills = playbooks (SKILL.md / agent skills / design systems) to follow; code = a snippet or pattern across all code (needs KOJY_GITHUB_TOKEN on the server). Do this BEFORE writing a big feature, a website or a video, and whenever you're unsure how something is usually done.",
      parameters: { type: "object", properties: { query: str("what you want, e.g. 'landing page tailwind saas' or 'highrise bot economy'"), kind: { type: "string", enum: ["repos", "skills", "code"] }, language: str("e.g. python, typescript, html"), min_stars: { type: "integer", description: "default 20 for repos" }, count: { type: "integer", description: "1-10, default 6" } }, required: ["query"] },
    },
  },
  {
    type: "function", function: {
      name: "github_read",
      description: "Read from a public GitHub repository: action=info (description, licence, stars), tree (its files), readme, or file (one file's text; long ones in parts with start_line/end_line). Reading a project's real code is how you copy a good STRUCTURE or technique — rewrite it for this project; copy code verbatim only if the licence is MIT/Apache/BSD/ISC (and keep its notice).",
      parameters: { type: "object", properties: { repo: str("owner/name, or a github.com URL"), action: { type: "string", enum: ["info", "tree", "readme", "file"] }, path: str("with file: path in the repo; with tree: only under this folder"), ref: str("branch, tag or commit (default: the main branch)"), start_line: { type: "integer" }, end_line: { type: "integer" } }, required: ["repo"] },
    },
  },
];

/** Only KOJY_GITHUB_TOKEN counts: a general GITHUB_TOKEN in the environment belongs to something else. */
const token = () => process.env.KOJY_GITHUB_TOKEN?.trim() || "";
const api = async (path: string): Promise<{ status: number; json: unknown; text: string }> => {
  const t = token();
  const get = (auth: string) => fetchPublic(`https://api.github.com${path}`, undefined, { raw: true, headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(auth ? { authorization: `Bearer ${auth}` } : {}) } });
  let page = await get(t);
  if (t && page.status === 401) page = await get(""); // a bad token must not break reading public repositories
  let json: unknown = null;
  try { json = JSON.parse(page.text); } catch { /* not JSON */ }
  return { status: page.status, json, text: page.text };
};

const limitNote = (status: number, text: string) =>
  status === 403 || status === 429 ? `GitHub's search limit is used up for now${token() ? "" : " (an admin can set KOJY_GITHUB_TOKEN on the server for a much higher limit)"}. ${/rate limit/i.test(text) ? "" : ""}Try again in a minute, or use web_search with "site:github.com …".` :
  status === 401 ? "GitHub refused the server's KOJY_GITHUB_TOKEN (it is wrong or expired)." :
  status === 422 ? "GitHub couldn't understand that search; use plain words." : `GitHub answered HTTP ${status}.`;

/** "owner/name" from "https://github.com/owner/name/tree/main/x" or "owner/name". */
export function parseRepo(input: string): { owner: string; name: string; ref?: string; path?: string } | null {
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.*))?)?\/?$/.exec(input.trim());
  if (!m || m[1] === "orgs" || m[1] === "topics") return null;
  return { owner: m[1]!, name: m[2]!, ...(m[3] ? { ref: m[3] } : {}), ...(m[4] ? { path: m[4] } : {}) };
}

interface Repo { full_name: string; description: string | null; stargazers_count: number; language: string | null; license: { spdx_id?: string } | null; pushed_at: string; html_url: string; topics?: string[]; archived?: boolean; default_branch?: string }

/** What a licence allows, in one line for Kojy. */
export function licenseAdvice(spdx: string | undefined | null): string {
  if (!spdx || spdx === "NOASSERTION") return "no clear licence → use the IDEAS only; write your own code";
  if (/^(MIT|Apache-2\.0|BSD-[23]-Clause|ISC|0BSD|Unlicense|CC0-1\.0|Zlib)$/i.test(spdx)) return `${spdx} → you may adapt the code; keep its copyright notice in a comment`;
  if (/GPL|AGPL|SSPL|CC-BY-NC|BUSL/i.test(spdx)) return `${spdx} → copyleft/restricted: take the ideas, don't paste its code`;
  return `${spdx} → check before copying; ideas are always fine`;
}

const ago = (iso: string) => { const d = Math.round((Date.now() - Date.parse(iso)) / 86_400_000); return d < 1 ? "today" : d < 60 ? `${d}d ago` : d < 730 ? `${Math.round(d / 30)}mo ago` : `${Math.round(d / 365)}y ago`; };

async function search(args: Args): Promise<ToolResult> {
  const q = s(args.query).trim();
  if (!q) return { ok: false, output: "Say what to search for.", summary: "No query" };
  const kind = ["repos", "skills", "code"].includes(s(args.kind)) ? s(args.kind) : "repos";
  const count = Math.min(10, Math.max(1, Number(args.count) || 6));
  const lang = s(args.language).trim();

  if (kind === "code") {
    if (!token()) return { ok: false, output: "GitHub only allows code search for signed-in callers and this server has no KOJY_GITHUB_TOKEN. Use kind=repos to find projects and read their files (github_read tree/file), or ask the owner's admin to set KOJY_GITHUB_TOKEN (a read-only token is enough).", summary: "Code search needs a GitHub token" };
    const r = await api(`/search/code?q=${encodeURIComponent(`${q}${lang ? ` language:${lang}` : ""}`)}&per_page=${count}`);
    if (r.status !== 200) return { ok: false, output: limitNote(r.status, r.text), summary: "GitHub code search failed" };
    const items = ((r.json as { items?: { path: string; html_url: string; repository: { full_name: string } }[] }).items ?? []);
    if (!items.length) return { ok: true, output: "No code matched.", summary: "No code found" };
    return { ok: true, output: `${untrusted(items.map((i, n) => `${n + 1}. ${i.repository.full_name}  ${i.path}\n   ${i.html_url}`).join("\n"))}\nRead one with github_read repo=<owner/name> action=file path=<path>.`, summary: `Found ${items.length} code matches` };
  }

  const stars = Math.max(0, Number(args.min_stars ?? 20) || 0);
  const noLists = "-topic:awesome -topic:awesome-list -topic:list";
  const run = async (qs: string, sort = "") => api(`/search/repositories?q=${encodeURIComponent(qs)}${sort}&per_page=${count}`);
  let items: Repo[] = [];
  let status = 200; let body = "";
  const collect = (r: { status: number; json: unknown; text: string }) => { if (r.status !== 200) { status = r.status; body = r.text; return; } for (const x of (r.json as { items?: Repo[] }).items ?? []) if (!x.archived && !items.some((y) => y.full_name === x.full_name)) items.push(x); };
  if (kind === "skills") {
    // Skills are folders with a SKILL.md: the topics people tag them with are the best signal.
    // (Few requests: GitHub allows only ~10 searches a minute without a token.)
    for (const topic of ["agent-skills", "claude-skills"]) {
      if (items.length >= count) break;
      collect(await run(`${q} topic:${topic}${lang ? ` language:${lang}` : ""}`, "&sort=stars&order=desc"));
    }
    items.sort((a, b) => b.stargazers_count - a.stargazers_count);
  } else {
    collect(await run(`${q} in:name,description,readme${lang ? ` language:${lang}` : ""} stars:>=${stars} archived:false ${noLists}`));
    if (!items.length && status === 200) collect(await run(`${q}${lang ? ` language:${lang}` : ""} ${noLists}`));
  }
  items = items.slice(0, count);
  if (!items.length && status !== 200) return { ok: false, output: limitNote(status, body), summary: "GitHub search failed" };
  let extra = "";
  if (kind === "skills" && token()) {
    const c = await api(`/search/code?q=${encodeURIComponent(`filename:SKILL.md ${q}`)}&per_page=${count}`);
    const files = ((c.json as { items?: { path: string; repository: { full_name: string } }[] } | null)?.items ?? []);
    if (c.status === 200 && files.length) extra = `\nSKILL.md files matching:\n${files.map((f) => `- ${f.repository.full_name}  ${f.path}`).join("\n")}`;
  }
  if (!items.length && !extra) return { ok: true, output: `No repositories found for "${q}". Try fewer or more general words.`, summary: `No GitHub results for ${q.slice(0, 40)}` };
  const list = items.map((x, n) => `${n + 1}. ${x.full_name} ★${x.stargazers_count} · ${x.language ?? "?"} · updated ${ago(x.pushed_at)}\n   ${(x.description ?? "").slice(0, 160)}\n   licence: ${licenseAdvice(x.license?.spdx_id)}`).join("\n");
  const how = kind === "skills"
    ? "A skill is a folder with SKILL.md (instructions) plus references. github_read tree to find SKILL.md / references, read them, then FOLLOW their rules for the work you're doing."
    : "Next: github_read action=tree to see how it's organised, then read the 2-4 files that matter (the entry point, the part that does what you need). Take the structure and technique; rewrite for this project.";
  return { ok: true, output: `${untrusted(list)}${extra}\n${how}`, summary: `Found ${items.length} GitHub projects for ${q.slice(0, 40)}` };
}

async function read(args: Args): Promise<ToolResult> {
  const parsed = parseRepo(s(args.repo));
  if (!parsed) return { ok: false, output: "repo must look like owner/name or https://github.com/owner/name.", summary: "Bad repository name" };
  const { owner, name } = parsed;
  const action = ["info", "tree", "readme", "file"].includes(s(args.action)) ? s(args.action) : parsed.path ? "file" : "info";
  const ref = s(args.ref).trim() || parsed.ref || "";
  const full = `${owner}/${name}`;

  if (action === "info") {
    const r = await api(`/repos/${full}`);
    if (r.status === 404) return { ok: false, output: `${full} doesn't exist or is private.`, summary: `${full} not found` };
    if (r.status !== 200) return { ok: false, output: limitNote(r.status, r.text), summary: "GitHub failed" };
    const x = r.json as Repo;
    return { ok: true, output: untrusted(`${x.full_name} ★${x.stargazers_count} · ${x.language ?? "?"} · updated ${ago(x.pushed_at)}\n${x.description ?? ""}\ntopics: ${(x.topics ?? []).join(", ") || "-"}\nbranch: ${x.default_branch}\nlicence: ${licenseAdvice(x.license?.spdx_id)}`), summary: `Looked up ${full}` };
  }
  if (action === "readme") {
    const r = await api(`/repos/${full}/readme${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`);
    if (r.status !== 200) return { ok: false, output: r.status === 404 ? `${full} has no README (or doesn't exist).` : limitNote(r.status, r.text), summary: `No README for ${full}` };
    const j = r.json as { content?: string; encoding?: string; path?: string };
    const text = Buffer.from(j.content ?? "", "base64").toString("utf8");
    return { ok: true, output: `${j.path ?? "README"} of ${full}:\n${untrusted(text.slice(0, 12_000))}${text.length > 12_000 ? "\n… (cut; read the rest with github_read file)" : ""}`, summary: `Read ${full}'s README` };
  }
  if (action === "tree") {
    const r = await api(`/repos/${full}/git/trees/${encodeURIComponent(ref || "HEAD")}?recursive=1`);
    if (r.status !== 200) return { ok: false, output: r.status === 404 ? `${full} (${ref || "main branch"}) wasn't found.` : limitNote(r.status, r.text), summary: `Couldn't list ${full}` };
    const j = r.json as { tree?: { path: string; type: string; size?: number }[]; truncated?: boolean };
    const under = (parsed.path || s(args.path)).replace(/^\/+|\/+$/g, "");
    const noise = /(^|\/)(node_modules|dist|build|\.git|vendor|__pycache__|\.next)(\/|$)|\.(lock|min\.js|map|png|jpe?g|gif|ico|woff2?|ttf|mp4|webm|zip|svg)$|package-lock\.json$/i;
    const files = (j.tree ?? []).filter((t) => t.type === "blob" && (!under || t.path.startsWith(`${under}/`)) && !noise.test(t.path));
    const shown = files.slice(0, 250);
    return { ok: true, output: `${full}${under ? `/${under}` : ""} — ${files.length} files${j.truncated ? " (GitHub cut its list: very big repo)" : ""}:\n${untrusted(shown.map((t) => `${t.path}${t.size ? ` (${t.size > 9999 ? `${Math.round(t.size / 1024)}KB` : `${t.size}B`})` : ""}`).join("\n"))}${files.length > shown.length ? `\n… ${files.length - shown.length} more (pass path=<folder> to list one folder)` : ""}`, summary: `Listed ${full}` };
  }
  // file
  const filePath = (s(args.path) || parsed.path || "").replace(/^\/+/, "");
  if (!filePath) return { ok: false, output: "file needs path (see github_read tree).", summary: "No file path" };
  const page = await fetchPublic(`https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(ref || "HEAD")}/${filePath.split("/").map(encodeURIComponent).join("/")}`, undefined, { raw: true });
  if (page.status === 404) return { ok: false, output: `${filePath} isn't in ${full}${ref ? ` at ${ref}` : ""}. List the files with github_read tree.`, summary: `${filePath} not found` };
  if (page.status !== 200) return { ok: false, output: `GitHub answered HTTP ${page.status}.`, summary: "GitHub failed" };
  const lines = page.text.split("\n");
  const a = Math.max(1, Number(args.start_line) || 1);
  const b = Math.min(lines.length, Number(args.end_line) || a + 219);
  const body = lines.slice(a - 1, b).map((l, i) => `${a + i}\t${l.slice(0, 400)}`).join("\n");
  return { ok: true, output: `${full}/${filePath} (lines ${a}-${b} of ${lines.length}):\n${untrusted(body.slice(0, 14_000))}${b < lines.length ? `\n… more: start_line=${b + 1}` : ""}`, summary: `Read ${full}/${filePath.split("/").pop()}` };
}

export async function runGithubTool(name: string, args: Args): Promise<ToolResult | null> {
  try {
    if (name === "github_search") return await search(args);
    if (name === "github_read") return await read(args);
  } catch (e) {
    const m = (e as Error).message;
    return { ok: false, output: `GitHub couldn't be reached: ${m}`, summary: "GitHub unreachable" };
  }
  return null;
}
