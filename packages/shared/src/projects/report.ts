/**
 * The report card: one look at everything that decides whether a bot works
 * (packages, code, Discord setup, secrets, every command, unfinished parts,
 * health), each line marked ✅ / ⚠ / ❌. The runner builds it
 * (apps/runner/src/agent/report.ts); the website shows it on the Checks tab
 * and in the chat; Kojy reads it as text.
 * OWNERSHIP: packages/shared/src/projects
 */

export type ReportMark = "ok" | "warn" | "bad" | "info";

export type ReportSectionId = "packages" | "code" | "discord" | "secrets" | "commands" | "unfinished" | "health";

export interface ReportLine {
  mark: ReportMark;
  text: string;
  /** Where, when known ("games.py:20"). */
  where?: string;
  /** Who can fix a red line: Kojy (in the code) or the owner (a portal, a secret). */
  fixBy?: "kojy" | "owner";
}

export interface ReportSection {
  id: ReportSectionId;
  title: string;
  /** The worst mark of its lines (info when it couldn't be checked). */
  mark: ReportMark;
  /** One line: "4 in requirements.txt, no conflicts". */
  summary: string;
  lines: ReportLine[];
}

export type ReportTrigger = "owner" | "kojy" | "build" | "upload" | "checkup";

export interface BotReport {
  at: number;
  /** How long the checks took. */
  ms: number;
  trigger: ReportTrigger;
  platform: "highrise" | "discord" | "telegram" | "other";
  sections: ReportSection[];
  /** The code it checked (a hash of the files): a card for other code is out of date. */
  code?: string;
  /** Red and amber lines in all. */
  reds: number;
  warns: number;
  /** Compared with the card before it (absent on a first card). */
  since?: { at: number; fixed: number; fresh: number; freshLines: string[] };
}

export const SECTION_TITLES: Record<ReportSectionId, string> = {
  packages: "Packages", code: "Code", discord: "Discord", secrets: "Secrets",
  commands: "Commands", unfinished: "Unfinished", health: "Health",
};

export const MARK_ICON: Record<ReportMark, string> = { ok: "✅", warn: "⚠", bad: "❌", info: "·" };

const RANK: Record<ReportMark, number> = { info: 0, ok: 1, warn: 2, bad: 3 };

/** The worst of the marks (ok when there are none). */
export function worstMark(marks: ReportMark[], fallback: ReportMark = "ok"): ReportMark {
  return marks.reduce<ReportMark>((w, m) => (RANK[m] > RANK[w] ? m : w), fallback);
}

export function makeSection(id: ReportSectionId, summary: string, lines: ReportLine[], mark?: ReportMark): ReportSection {
  return { id, title: SECTION_TITLES[id], summary, lines, mark: mark ?? worstMark(lines.map((l) => l.mark)) };
}

/** A red or amber line's identity across cards: its section and text without numbers that move (line numbers, counts). */
export function lineKey(section: ReportSectionId, line: ReportLine): string {
  return `${section}|${line.text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 200)}`;
}

const redKeys = (r: Pick<BotReport, "sections">) =>
  new Set(r.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad").map((l) => lineKey(s.id, l))));

/** Counts the reds and compares with the card before (fixed since then, new since then). */
export function finishReport(r: Omit<BotReport, "reds" | "warns" | "since">, previous: Pick<BotReport, "at" | "sections"> | null): BotReport {
  const all = r.sections.flatMap((s) => s.lines);
  const out: BotReport = { ...r, reds: all.filter((l) => l.mark === "bad").length, warns: all.filter((l) => l.mark === "warn").length };
  if (previous) {
    const before = redKeys(previous), now = redKeys(r);
    const freshLines = r.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad" && !before.has(lineKey(s.id, l))).map((l) => `${s.title}: ${l.text}`));
    out.since = { at: previous.at, fixed: [...before].filter((k) => !now.has(k)).length, fresh: freshLines.length, freshLines: freshLines.slice(0, 10) };
  }
  return out;
}

export const isGreen = (r: Pick<BotReport, "reds">) => r.reds === 0;

/** "2 ❌ fixed since yesterday", "1 new ❌ since 3 hours ago" ("" with nothing to say). */
export function sinceText(r: BotReport): string {
  if (!r.since) return "";
  // From this card's own time: "since yesterday" means since the card a day before this one.
  const ago = agoText(r.at - r.since.at);
  const parts = [
    r.since.fixed ? `${r.since.fixed} ❌ fixed` : "",
    r.since.fresh ? `${r.since.fresh} new ❌` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")} since ${ago}` : "";
}

export function agoText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 2) return "a minute ago";
  if (min < 60) return `${min} minutes ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? "an hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** The card as text: what Kojy reads, and the chat message's words. */
export function describeReport(r: BotReport, opts: { maxLines?: number } = {}): string {
  const max = opts.maxLines ?? 8;
  const head = r.reds ? `Report card: ${r.reds} ❌${r.warns ? `, ${r.warns} ⚠` : ""}` : `Report card: all green${r.warns ? ` (${r.warns} ⚠)` : ""}`;
  const since = sinceText(r);
  const out = [`${head}${since ? ` — ${since}` : ""}`];
  for (const s of r.sections) {
    out.push(`${s.title}: ${MARK_ICON[s.mark]} ${s.summary}`);
    const shown = s.lines.filter((l) => l.mark === "bad" || l.mark === "warn");
    for (const l of shown.slice(0, max)) out.push(`  ${MARK_ICON[l.mark]} ${l.text}${l.where ? ` (${l.where})` : ""}${l.mark === "bad" && l.fixBy === "owner" ? " [owner]" : ""}`);
    if (shown.length > max) out.push(`  …and ${shown.length - max} more`);
  }
  return out.join("\n");
}

/** The red lines Kojy can fix itself, as text (empty when there are none). */
export function kojyReds(r: BotReport): string[] {
  return r.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad" && l.fixBy !== "owner").map((l) => `${s.title}: ${l.text}${l.where ? ` (${l.where})` : ""}`));
}

/** "Fix with Kojy": every red line as one request in the bot's chat. */
export function fixTask(r: BotReport): string {
  const reds = r.sections.flatMap((s) => s.lines.filter((l) => l.mark === "bad").map((l) => `- ${s.title}: ${l.text}${l.where ? ` (${l.where})` : ""}${l.fixBy === "owner" ? " — needs me (tell me exactly what to do)" : ""}`));
  return `Fix the red lines on the report card:\n${reds.join("\n")}\n\nFix each one in the code where you can, test it, and tell me what you changed. For the ones only I can fix, tell me exactly what to do.`;
}
