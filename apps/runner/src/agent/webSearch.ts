/**
 * web_search: search services first, the DuckDuckGo results page as backup.
 * OWNERSHIP: apps/runner/src/agent
 *
 * Before: Kojy only read DuckDuckGo's HTML page. When that page changed or
 * refused the request, Kojy got "found nothing usable" and believed there
 * were no results. Now:
 *   1. a search service, when its key is set (BRAVE_SEARCH_API_KEY,
 *      TAVILY_API_KEY, SERPER_API_KEY): real APIs that don't change under us;
 *   2. the DuckDuckGo page as backup (no key needed);
 *   3. when every one fails, Kojy is told plainly that search is unavailable
 *      and why, which is different from "no results".
 * Requests go through fetchPublic (public addresses only).
 */

import { fetchPublic, type FetchedPage } from "./webFetch.js";

export interface SearchResult { title: string; url: string; snippet: string }

export type SearchOutcome =
  | { kind: "results"; source: string; results: SearchResult[] }
  /** The search worked and really found nothing. */
  | { kind: "empty"; source: string }
  /** Every search failed: the reasons, one per source. */
  | { kind: "unavailable"; reasons: string[] };

type Fetch = (url: string, opts?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<FetchedPage>;
const defaultFetch: Fetch = (url, opts) => fetchPublic(url, undefined, { raw: true, ...(opts ?? {}) });

const text = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
const tidy = (r: { title?: unknown; url?: unknown; snippet?: unknown }): SearchResult | null => {
  const url = typeof r.url === "string" ? r.url : "";
  if (!/^https?:\/\//.test(url)) return null;
  return { title: text(String(r.title ?? "")).slice(0, 140) || url, url, snippet: text(String(r.snippet ?? "")).slice(0, 260) };
};

/** Results from DuckDuckGo's HTML page: title, the real address (not DuckDuckGo's redirect), snippet. */
export function parseSearchResults(html: string, max = 8): SearchResult[] {
  const out: SearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const b of blocks) {
    if (/result--ad\b/.test(b.slice(0, 200))) continue;
    const a = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(b) ?? /<a[^>]*href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(b);
    if (!a) continue;
    let url = a[1]!.replace(/&amp;/g, "&");
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect) { try { url = decodeURIComponent(redirect[1]!); } catch { continue; } }
    if (url.startsWith("//")) url = `https:${url}`;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(b);
    out.push({ title: text(a[2]!).slice(0, 140), url, snippet: snip ? text(snip[1]!).slice(0, 260) : "" });
    if (out.length >= max) break;
  }
  return out;
}

/** DuckDuckGo's own "nothing found" page (as opposed to a page we can't read). */
const NO_RESULTS_PAGE = /class="[^"]*\bno-results\b|result--no-result|>\s*No results\.?\s*</i;

/** Why a service's answer isn't usable, in words. */
function httpProblem(name: string, status: number, keyEnv?: string): string {
  if (status === 401 || status === 403) return keyEnv ? `${name} refused the key (check ${keyEnv})` : `${name} refused the request (HTTP ${status})`;
  if (status === 429) return `${name}'s search limit is used up for now`;
  if (status === 202) return `${name} asked for a robot check instead of answering`;
  return `${name} answered HTTP ${status}`;
}

const failure = (err: unknown) => {
  const m = err instanceof Error ? err.message : String(err);
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(m)) return "this server can't look up its address (no DNS or internet)";
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/.test(m)) return "the connection failed (a firewall, or no direct internet access)";
  if (/no answer within|timed? ?out/i.test(m)) return "no answer in time";
  if (/certificate|self.signed|UNABLE_TO_VERIFY/i.test(m)) return "its certificate isn't trusted on this server (a proxy replacing HTTPS certificates?)";
  return m.slice(0, 160);
};

interface Source { name: string; search: (q: string, fetch: Fetch) => Promise<SearchOutcome> }

const brave = (key: string): Source => ({
  name: "Brave Search",
  async search(q, fetch) {
    const page = await fetch(`https://api.search.brave.com/res/v1/web/search?count=8&q=${encodeURIComponent(q)}`, {
      headers: { accept: "application/json", "x-subscription-token": key },
    });
    if (page.status !== 200) return { kind: "unavailable", reasons: [httpProblem("Brave Search", page.status, "BRAVE_SEARCH_API_KEY")] };
    const data = JSON.parse(page.text) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
    const results = (data.web?.results ?? []).map((r) => tidy({ title: r.title, url: r.url, snippet: r.description })).filter((r): r is SearchResult => !!r).slice(0, 8);
    return results.length ? { kind: "results", source: "Brave Search", results } : { kind: "empty", source: "Brave Search" };
  },
});

const tavily = (key: string): Source => ({
  name: "Tavily",
  async search(q, fetch) {
    const page = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ api_key: key, query: q, max_results: 8, search_depth: "basic" }),
    });
    if (page.status !== 200) return { kind: "unavailable", reasons: [httpProblem("Tavily", page.status, "TAVILY_API_KEY")] };
    const data = JSON.parse(page.text) as { results?: { title?: string; url?: string; content?: string }[] };
    const results = (data.results ?? []).map((r) => tidy({ title: r.title, url: r.url, snippet: r.content })).filter((r): r is SearchResult => !!r).slice(0, 8);
    return results.length ? { kind: "results", source: "Tavily", results } : { kind: "empty", source: "Tavily" };
  },
});

const serper = (key: string): Source => ({
  name: "Serper",
  async search(q, fetch) {
    const page = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key },
      body: JSON.stringify({ q, num: 8 }),
    });
    if (page.status !== 200) return { kind: "unavailable", reasons: [httpProblem("Serper", page.status, "SERPER_API_KEY")] };
    const data = JSON.parse(page.text) as { organic?: { title?: string; link?: string; snippet?: string }[] };
    const results = (data.organic ?? []).map((r) => tidy({ title: r.title, url: r.link, snippet: r.snippet })).filter((r): r is SearchResult => !!r).slice(0, 8);
    return results.length ? { kind: "results", source: "Serper (Google)", results } : { kind: "empty", source: "Serper (Google)" };
  },
});

const duckduckgo = (base: string): Source => ({
  name: "the DuckDuckGo page",
  async search(q, fetch) {
    const page = await fetch(base + encodeURIComponent(q));
    if (page.status !== 200) return { kind: "unavailable", reasons: [httpProblem("the DuckDuckGo page", page.status)] };
    const results = parseSearchResults(page.text);
    if (results.length) return { kind: "results", source: "DuckDuckGo", results };
    if (NO_RESULTS_PAGE.test(page.text)) return { kind: "empty", source: "DuckDuckGo" };
    // A 200 page without results or a "No results" notice: the page changed, or it's a robot check.
    return { kind: "unavailable", reasons: ["the DuckDuckGo page came back in a form KojyAI can't read (it changed, or asked for a robot check)"] };
  },
});

/** The search services in the order they're tried (from the environment). */
export function searchSources(env: NodeJS.ProcessEnv = process.env): Source[] {
  const out: Source[] = [];
  const key = (v: string | undefined) => (v && v.trim() && !/placeholder|^your[_-]/i.test(v) ? v.trim() : null);
  const b = key(env.BRAVE_SEARCH_API_KEY), t = key(env.TAVILY_API_KEY), g = key(env.SERPER_API_KEY);
  if (b) out.push(brave(b));
  if (t) out.push(tavily(t));
  if (g) out.push(serper(g));
  out.push(duckduckgo(env.KOJY_SEARCH_URL ?? "https://html.duckduckgo.com/html/?q="));
  return out;
}

/** Names of the search sources, for the Status page. */
export const searchSourceNames = (env: NodeJS.ProcessEnv = process.env) => searchSources(env).map((s) => s.name);

/**
 * Tries each source in turn: the first with results wins. A source that
 * really found nothing counts as an answer, but the next is still tried
 * (another index may know the page); "unavailable" only when none worked.
 */
export async function webSearch(query: string, opts: { env?: NodeJS.ProcessEnv; fetch?: Fetch } = {}): Promise<SearchOutcome> {
  const fetch = opts.fetch ?? defaultFetch;
  const reasons: string[] = [];
  let empty: SearchOutcome | null = null;
  for (const source of searchSources(opts.env)) {
    try {
      const got = await source.search(query, fetch);
      if (got.kind === "results") return got;
      if (got.kind === "empty") empty ??= got;
      else reasons.push(...got.reasons);
    } catch (err) {
      reasons.push(`${source.name}: ${failure(err)}`);
    }
  }
  return empty ?? { kind: "unavailable", reasons };
}
