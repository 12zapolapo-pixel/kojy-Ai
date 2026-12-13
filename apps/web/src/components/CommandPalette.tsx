/**
 * Command Palette — Ctrl+K / ⌘K
 * OWNERSHIP: apps/web/src/components
 *
 * Step 39: searches everything — bots, file names, what's in the code
 * (commands too: "!daily" finds the bot that answers it) and chats with Kojy
 * — plus pages and actions. Keyboard: ↑/↓, Enter, Esc.
 */

import { useState, useEffect, useRef, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import clsx from "clsx";
import { trpc } from "../lib/trpc";

interface CommandItem {
  id:       string;
  type:     "bot" | "nav" | "action" | "file" | "code" | "chat";
  label:    string;
  subtitle?: string | undefined;
  icon:     string;
  action:   () => void;
  keywords: string[];
}

const PAGES: { id: string; icon: string; label: string; to: string; keywords: string[] }[] = [
  { id: "studio",  icon: "✦", label: "Bot Studio",    to: "/studio",          keywords: ["studio", "home", "kojy", "chat", "bots"] },
  { id: "new",     icon: "+", label: "New bot",       to: "/studio/new",      keywords: ["new", "create", "bot", "add", "starter", "template", "zip"] },
  { id: "stats",   icon: "▦", label: "Analytics",     to: "/analytics",       keywords: ["analytics", "stats", "data"] },
  { id: "infra",   icon: "⟁", label: "Server status", to: "/infrastructure",  keywords: ["server", "status", "disk", "backups", "health"] },
  { id: "set",     icon: "⚙", label: "Settings",      to: "/settings",        keywords: ["settings", "account", "profile", "theme", "dark", "password"] },
];

interface Props {
  onClose: () => void;
}

export function CommandPalette({ onClose }: Props) {
  const [query,    setQuery]    = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef  = useRef<HTMLInputElement>(null);
  const listRef   = useRef<HTMLDivElement>(null);
  const navigate  = useNavigate();
  const bots      = trpc.studio.bots.useQuery(undefined, { staleTime: 10_000 });
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(query.trim()), 250); return () => clearTimeout(t); }, [query]);
  const found = trpc.studio.search.useQuery({ q: debounced }, { enabled: debounced.length >= 2, staleTime: 5_000 });

  // Focus input on mount
  useEffect(() => { inputRef.current?.focus(); }, []);

  const go = (to: string) => () => { navigate(to); onClose(); };

  const allItems = useMemo<CommandItem[]>(() => [
    ...PAGES.map((n): CommandItem => ({ id: `nav-${n.id}`, type: n.id === "new" ? "action" : "nav", icon: n.icon, label: n.label, keywords: n.keywords, action: go(n.to) })),
    ...(bots.data ?? []).map((b): CommandItem => ({
      id: `bot-${b.id}`, type: "bot", icon: "◉", label: b.name, subtitle: b.live ? "running" : b.status, keywords: [b.name],
      action: go(b.kind === "python" ? `/studio/p/${b.id}` : `/studio/j/${b.id}`),
    })),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [bots.data]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 12);
    const local = allItems.filter((i) => i.label.toLowerCase().includes(q) || i.keywords.some((k) => k.toLowerCase().includes(q))).slice(0, 8);
    const seen = new Set(local.map((i) => i.id));
    const remote: CommandItem[] = (debounced.toLowerCase() === q ? found.data ?? [] : []).filter((h) => !(h.kind === "bot" && seen.has(`bot-${h.bot}`))).map((h, i): CommandItem => ({
      id: `s-${i}-${h.kind}-${h.bot}-${h.label}`, type: h.kind, icon: h.kind === "chat" ? "✉" : h.kind === "code" ? "⌗" : h.kind === "file" ? "▤" : "◉",
      label: h.label, subtitle: h.kind === "bot" ? undefined : `${h.botName} · ${h.detail}`, keywords: [],
      action: go(h.path ? `/studio/p/${h.bot}?panel=code&file=${encodeURIComponent(h.path)}` : `/studio/p/${h.bot}`),
    }));
    return [...local, ...remote].slice(0, 30);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, debounced, allItems, found.data]);

  // Keep selected in bounds
  useEffect(() => {
    setSelected((s) => Math.min(s, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setSelected((s) => Math.min(s + 1, filtered.length - 1)); }
      if (e.key === "ArrowUp")   { e.preventDefault(); setSelected((s) => Math.max(s - 1, 0)); }
      if (e.key === "Enter")     { filtered[selected]?.action(); }
      if (e.key === "Escape")    { onClose(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [filtered, selected, onClose]);

  // Scroll selected item into view
  useEffect(() => {
    const el = listRef.current?.children[selected] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const typeColors: Record<CommandItem["type"], string> = {
    nav:        "text-co-ink",
    bot:        "text-ok",
    action:     "text-amber-700",
    file:       "text-ink-2",
    code:       "text-violet-700",
    chat:       "text-ink-3",
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-ink/40 backdrop-blur-sm"
        style={{ zIndex: 600 }}
        onClick={onClose}
      />

      {/* Palette */}
      <div
        className="fixed top-[20%] left-1/2 -translate-x-1/2 w-full max-w-[640px] mx-4 bg-white border border-line rounded-2xl shadow-modal overflow-hidden animate-scale-in"
        style={{ zIndex: 601 }}
      >
        {/* Search input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-line">
          <span className="text-ink-3 text-sm flex-shrink-0">⌘</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelected(0); }}
            placeholder="Search bots, files, code, commands, chats…" aria-label="Search everything"
            className="flex-1 bg-transparent text-sm text-ink placeholder:text-ink-3 outline-none"
          />
          {query && (
            <button onClick={() => setQuery("")} className="text-ink-3 hover:text-ink-3 text-xs">✕</button>
          )}
          <kbd className="hidden sm:flex items-center gap-1 px-1.5 py-0.5 bg-ink/[0.04] border border-line rounded text-[10px] text-ink-3">ESC</kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-[360px] overflow-y-auto scrollbar-thin py-2">
          {filtered.length === 0 ? (
            <div className="text-center py-10 text-ink-3 text-sm">{found.isFetching ? "Searching…" : `No results for "${query}"`}</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                onClick={item.action}
                onMouseEnter={() => setSelected(idx)}
                className={clsx(
                  "w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors",
                  idx === selected ? "bg-ink/[0.05]" : "hover:bg-ink/[0.03]",
                )}
              >
                <span className={clsx("text-sm w-5 text-center flex-shrink-0", typeColors[item.type])}>
                  {item.icon}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-ink truncate">{item.label}</p>
                  {item.subtitle && (
                    <p className="text-[11px] text-ink-3 truncate">{item.subtitle}</p>
                  )}
                </div>
                <span className={clsx("text-[9px] font-mono px-1.5 py-0.5 rounded uppercase", typeColors[item.type], "bg-ink/[0.04]")}>
                  {item.type}
                </span>
              </button>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-4 px-4 py-2 border-t border-line">
          <FooterHint keys="↑↓" label="navigate" />
          <FooterHint keys="↵"  label="select" />
          <FooterHint keys="esc" label="close" />
        </div>
      </div>
    </>
  );
}

function FooterHint({ keys, label }: { keys: string; label: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <kbd className="px-1.5 py-0.5 bg-ink/[0.04] border border-line rounded text-[10px] text-ink-3 font-mono">{keys}</kbd>
      <span className="text-[10px] text-ink-3">{label}</span>
    </div>
  );
}
