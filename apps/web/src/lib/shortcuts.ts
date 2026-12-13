/**
 * Step 39: single-key shortcuts on the bot page (Shift+R run, Shift+S stop,
 * Shift+N new chat). Ignored while typing in a field or the code editor.
 */
import { useEffect, useRef } from "react";

function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest?.(".monaco-editor, [role=dialog]");
}

/** Calls fn on Shift+<key> (key is a capital letter). */
export function useShortcut(key: string, fn: () => void, enabled = true): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const h = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.key !== key || typing(e.target)) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [key, enabled]);
}
