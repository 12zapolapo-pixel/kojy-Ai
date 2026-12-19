/**
 * Security plan S3: the headers that keep a bot's web pages (/b/<key>/) away from the
 * website. Shared so the API (apps/api web.ts) and Kojy's page checks (the runner's
 * browser) treat a bot's page exactly alike.
 */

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

/** Set on every answer from a bot's page (the API adds Cross-Origin-Resource-Policy: cross-origin for /b/ too). */
export const BOT_PAGE_HEADERS: Record<string, string> = {
  "content-security-policy": BOT_PAGE_CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "cross-origin",
};

/** Headers a bot may not send: they would loosen the ones above. */
export const DROP_FROM_BOT = new Set(["set-cookie2", "content-security-policy", "content-security-policy-report-only", "x-frame-options", "access-control-allow-origin", "access-control-allow-credentials", "strict-transport-security", "clear-site-data", "service-worker-allowed"]);

/**
 * A bot's own address (https://<key>.<BOT_SITE_DOMAIN>/) is its own website, a
 * different origin from KojyAI's: it can't read the website's storage, so no
 * sandbox. The referrer stays on (as on any site): YouTube's player refuses to
 * play in a page that sends none.
 */
export const BOT_SITE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin-allow-popups",
  "cross-origin-resource-policy": "cross-origin",
};

/** Headers a bot may not send from its own address (its cookies are rewritten instead). */
export const DROP_FROM_BOT_SITE = new Set(["set-cookie", "set-cookie2", "strict-transport-security"]);

/** A bot's cookie at its own address: kept to that address (any Domain removed, so it can't reach the website or other bots). */
export function siteCookie(raw: string): string {
  const [pair = "", ...attrs] = raw.split(";");
  return [pair.trim(), ...attrs.map((a) => a.trim()).filter((a) => a && !/^domain\s*=/i.test(a))].join("; ");
}
