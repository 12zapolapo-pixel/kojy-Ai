/**
 * Security plan S1: the one list of website origins allowed to call the API
 * from a browser (CORS) and to open the live-update socket. FRONTEND_URL, plus
 * any extra ones in CORS_ORIGINS (comma-separated, e.g. a staging site).
 * WS_EXTRA_ALLOWED_ORIGINS is the older name, still read.
 */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = `${env.CORS_ORIGINS ?? ""},${env.WS_EXTRA_ALLOWED_ORIGINS ?? ""}`
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
  const main = (env.FRONTEND_URL ?? "http://localhost:5173").trim().replace(/\/+$/, "");
  return [...new Set([main, ...extra])].filter((o) => o !== "*");
}
