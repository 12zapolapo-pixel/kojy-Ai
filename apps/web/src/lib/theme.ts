/**
 * Step 39: light, dark, or follow the device. Kept in this browser; applied
 * as html.dark (index.html applies it before the page draws, so no flash).
 */
import { useEffect, useState } from "react";

export type Theme = "light" | "dark" | "system";
const KEY = "kojy:theme";

export function getTheme(): Theme {
  try { const t = localStorage.getItem(KEY); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; }
}

const media = (): MediaQueryList | null => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null);

export function isDark(t: Theme = getTheme()): boolean {
  return t === "dark" || (t === "system" && !!media()?.matches);
}

export function applyTheme(): void {
  const dark = isDark();
  document.documentElement.classList.toggle("dark", dark);
  window.dispatchEvent(new CustomEvent("kojy:theme", { detail: dark }));
}

export function setTheme(t: Theme): void {
  try { if (t === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* private mode */ }
  applyTheme();
}

/** Follows the device's setting while the theme is "system". Call once at start. */
export function watchSystemTheme(): void {
  media()?.addEventListener?.("change", () => { if (getTheme() === "system") applyTheme(); });
  applyTheme();
}

/** True while the page is dark (re-renders when it changes). */
export function useDark(): boolean {
  const [dark, setDark] = useState(() => (typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : false));
  useEffect(() => {
    const h = (e: Event) => setDark(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("kojy:theme", h);
    return () => window.removeEventListener("kojy:theme", h);
  }, []);
  return dark;
}
