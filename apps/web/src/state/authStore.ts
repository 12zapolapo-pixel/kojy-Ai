/**
 * Auth Store — Zustand
 *
 * OWNERSHIP: apps/web/src/state
 * LAYER: Frontend — authentication and session management
 *
 * DESIGN:
 * - Token stored in memory (primary) + sessionStorage (tab persistence)
 * - FIX-AUDIT: corrected claim — sessionStorage does NOT prevent XSS-based
 *   token theft. It is exactly as readable by injected/malicious JS as
 *   localStorage; any script running on this origin can read either one.
 *   The real difference is persistence scope only: sessionStorage clears on
 *   tab close and isn't shared across tabs, which reduces a stolen token's
 *   useful lifetime and blast radius — a real but secondary benefit, not XSS
 *   protection. The genuine defense against XSS-based theft is the separate
 *   HttpOnly cookie below, which JS cannot read at all regardless of XSS.
 *   This sessionStorage-held token exists because the WebSocket gateway
 *   (apps/api/src/websocket/gateway.ts) requires an explicit auth message
 *   with a token after connecting — it doesn't read the HttpOnly cookie
 *   during the WS handshake — so a JS-readable token is a genuine
 *   requirement here, not an oversight. If this app is ever XSS'd, this
 *   token is exposed; that risk is inherent to the current WS auth design,
 *   not something this storage choice can fix.
 * - On app boot: check sessionStorage → validate with trpc.auth.me
 * - On login: server sets HttpOnly cookie + returns token for WS auth
 *
 * FIX: Previously used raw fetch() against tRPC endpoint — bypassed type safety,
 *      superjson transformer, and error middleware. Now uses a lightweight typed
 *      client that respects the tRPC protocol correctly.
 */

import { create } from "zustand";
import { immer }  from "zustand/middleware/immer";
import superjson  from "superjson";
import type { UserRole, UserTier } from "@kojyai/shared/types";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AuthUser {
  id:          string;
  email:       string;
  username:    string;
  displayName: string | null;
  avatarUrl:   string | null;
  role:        UserRole;
  tier:        UserTier;
  locale:      string;
  timezone:    string;
}

interface AuthStore {
  user:            AuthUser | null;
  token:           string | null;
  isAuthenticated: boolean;
  isLoading:       boolean;
  error:           string | null;

  initialize:  () => Promise<void>;
  setSession:  (token: string, user: AuthUser, remember?: boolean) => void;
  setUser:     (user: AuthUser) => void;
  logout:      () => Promise<void>;
  clearError:  () => void;
}

const SESSION_KEY = "kojyai_session_token";

/**
 * Where the token is kept: this tab only (sessionStorage, gone when the tab
 * or app closes) or, with "Remember me", this device (localStorage, until
 * the session expires or the owner signs out). Storage can be blocked
 * (private mode), so every access is guarded.
 */
const stores = (): Storage[] => {
  const out: Storage[] = [];
  try { out.push(sessionStorage); } catch { /* blocked */ }
  try { out.push(localStorage); } catch { /* blocked */ }
  return out;
};
function readToken(): string | null {
  for (const s of stores()) { try { const t = s.getItem(SESSION_KEY); if (t) return t; } catch { /* blocked */ } }
  return null;
}
function forgetToken(): void {
  for (const s of stores()) { try { s.removeItem(SESSION_KEY); } catch { /* blocked */ } }
}
function keepToken(token: string, remember: boolean): void {
  forgetToken();
  try { (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, token); } catch { /* kept in memory only */ }
}

// ─── Typed tRPC-compatible fetcher ────────────────────────────────────────────
// Uses the correct tRPC v11 GET query format and handles superjson-wrapped responses.

async function trpcGet<T>(
  procedure: string,
  token: string | null,
): Promise<T | null> {
  const url    = `/api/trpc/${procedure}?input={}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(url, { method: "GET", credentials: "include", headers });
  if (!res.ok) return null;

  // FIX-AUDIT: confirmed empirically against a real tRPC v11 + superjson
  // server that the wire format is result.data.json (superjson always wraps
  // in {json, meta}, even when meta is empty) — NOT result.data directly.
  // The old code returned the raw {json: {...}, meta} envelope as if it were
  // T itself, so every field on the returned object was undefined for any
  // caller (this function's only caller is auth.me in initialize() below —
  // every page load/refresh that restored a session from sessionStorage got
  // a "user" whose email/username/role/tier/etc. were all undefined, while
  // isAuthenticated still correctly showed true). superjson.deserialize()
  // (rather than a plain `.json` property access) also correctly handles any
  // future field needing real deserialization — Date, Map, Set, etc. — not
  // just today's all-string/null AuthUser shape.
  const json = await res.json() as { result?: { data?: unknown } };
  if (json?.result?.data === undefined) return null;
  return superjson.deserialize<T>(json.result.data as any);
}

async function trpcPost(
  procedure: string,
  token: string | null,
  body: object = {},
): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  await fetch(`/api/trpc/${procedure}`, {
    method: "POST", credentials: "include", headers,
    body: JSON.stringify({ json: body }),
  });
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useAuthStore = create<AuthStore>()(
  immer((set, get) => ({
    user:            null,
    token:           null,
    isAuthenticated: false,
    isLoading:       true,
    error:           null,

    initialize: async () => {
      set((s) => { s.isLoading = true; });

      try {
        const storedToken = readToken();
        const user = await trpcGet<AuthUser>("auth.me", storedToken);

        if (user) {
          set((s) => {
            s.user            = user;
            s.token           = storedToken;
            s.isAuthenticated = true;
            s.isLoading       = false;
            s.error           = null;
          });
        } else {
          forgetToken();
          set((s) => { s.user = null; s.token = null; s.isAuthenticated = false; s.isLoading = false; });
        }
      } catch {
        // Network error — don't clear session, let user retry
        set((s) => {
          s.isLoading = false;
          s.error     = "Connection error — check your internet and refresh.";
        });
      }
    },

    setSession: (token, user, remember = false) => {
      keepToken(token, remember);
      set((s) => { s.token = token; s.user = user; s.isAuthenticated = true; s.error = null; });
    },

    setUser: (user) => set((s) => { s.user = user; }),

    logout: async () => {
      try {
        await trpcPost("auth.logout", get().token);
      } catch {
        // Clear local state regardless of network error
      } finally {
        forgetToken();
        set((s) => { s.user = null; s.token = null; s.isAuthenticated = false; });
        window.location.href = "/login";
      }
    },

    clearError: () => set((s) => { s.error = null; }),
  })),
);

export function initializeAuth(): void {
  void useAuthStore.getState().initialize();
}
