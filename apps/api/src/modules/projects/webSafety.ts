/** Security plan S3: what keeps a bot's web pages (/b/<uuid>/) away from the website. See web.ts. */

/** An opaque origin for the bot's pages: they can't read the website's storage or script its windows; scripts, forms, pop-ups and downloads still work. */
export const BOT_PAGE_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";

/**
 * The sandbox gives a bot's page the origin "null", so the browser treats the
 * page loading its own files (fetch, XHR, WebGL textures) as cross-site and
 * blocks them unless the answer allows it. "*" without credentials lets any page
 * read the bot's public files, which anyone can already open; no cookies or
 * passwords are sent with such reads, and the website's own routes are untouched.
 */
export const BOT_PAGE_CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "content-length, content-type, etag, last-modified",
};

/** The browser's check before a cross-site request with custom headers or methods: answered here, never by the bot. */
export function botPreflight(method: string, requestMethod: string | undefined, requestHeaders: string | undefined): Record<string, string> | null {
  if (method !== "OPTIONS" || !requestMethod) return null;
  const headers: Record<string, string> = {
    ...BOT_PAGE_CORS,
    "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE",
    "access-control-max-age": "600",
  };
  // Only plain header names go back: no line breaks or other characters smuggled into the answer.
  const asked = (requestHeaders ?? "").split(",").map((h) => h.trim().toLowerCase()).filter((h) => /^[a-z0-9-]{1,64}$/.test(h) && h !== "cookie" && h !== "authorization");
  if (asked.length) headers["access-control-allow-headers"] = asked.slice(0, 20).join(", ");
  return headers;
}
/**
 * A bot's cookie, kept to the bot's own address: any Domain is removed and the
 * Path is forced under /b/<uuid>/, so it can't reach the website or other bots.
 */
export function scopeCookie(raw: string, prefix: string): string {
  const [pair = "", ...attrs] = raw.split(";");
  const kept = attrs.map((a) => a.trim()).filter((a) => a && !/^(domain|path)\s*=/i.test(a));
  let cookiePath = "/";
  for (const a of attrs) { const m = /^\s*path\s*=\s*(.*)$/i.exec(a); if (m) cookiePath = m[1]!.trim() || "/"; }
  if (!cookiePath.startsWith("/") || cookiePath.includes("..")) cookiePath = "/";
  return [pair.trim(), `Path=${prefix}${cookiePath === "/" ? "/" : cookiePath}`, ...kept].join("; ");
}

