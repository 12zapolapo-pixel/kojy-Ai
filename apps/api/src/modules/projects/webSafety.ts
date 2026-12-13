/** Security plan S3: what keeps a bot's web pages (/b/<uuid>/) away from the website. See web.ts. */

/** An opaque origin for the bot's pages: they can't read the website's storage or script its windows; scripts, forms, pop-ups and downloads still work. */
export const BOT_PAGE_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";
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

