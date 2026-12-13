/**
 * Step 26: the bot's About page — its README.md, which Kojy writes from the
 * code after each check (what it does, commands, secrets, data, files).
 */
import { trpc } from "../../lib/trpc";
import { MarkdownBlocks, inline } from "./ChatTab";

function Table({ rows }: { rows: string[] }) {
  const cells = (r: string) => r.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const [head, ...body] = rows.filter((r) => !/^\|\s*-+/.test(r));
  return (
    <table className="w-full text-sm border-collapse">
      <thead><tr>{cells(head ?? "").map((c, i) => <th key={i} className="text-left font-semibold text-ink border-b border-line py-1 pr-3">{c}</th>)}</tr></thead>
      <tbody>{body.map((r, n) => <tr key={n}>{cells(r).map((c, i) => <td key={i} className="py-1 pr-3 border-b border-line/60 align-top">{inline(c)}</td>)}</tr>)}</tbody>
    </table>
  );
}

export function AboutTab({ projectId }: { projectId: string }) {
  const file = trpc.projects.readFile.useQuery({ id: projectId, path: "README.md" }, { retry: false, refetchOnWindowFocus: false });
  if (file.isLoading) return <p className="p-6 text-sm text-ink-3">Loading…</p>;
  if (file.isError || !file.data?.content.trim()) {
    return <p className="p-6 text-sm text-ink-3">No About page yet. Kojy writes one after the next check of the bot (Checks tab → Run checks).</p>;
  }
  const own = !file.data.content.startsWith("<!-- Made by KojyAI");
  const lines = file.data.content.split("\n").filter((l) => !/^<!--.*-->$/.test(l));
  // Runs of table rows become tables; everything else is plain markdown.
  const parts: React.ReactNode[] = [];
  let run: string[] = [];
  let inTable = false;
  const flush = () => {
    if (run.length) parts.push(inTable ? <Table key={parts.length} rows={run} /> : <MarkdownBlocks key={parts.length} text={run.join("\n")} />);
    run = [];
  };
  for (const l of lines) {
    const row = l.trim().startsWith("|");
    if (row !== inTable) { flush(); inTable = row; }
    run.push(row ? l.trim() : l);
  }
  flush();
  return (
    <div className="h-full overflow-y-auto p-6 space-y-3 text-[14.5px] text-ink-2 max-w-3xl">
      <p className="text-xs text-ink-3">{own ? "Your own README.md. Kojy leaves it alone." : "Kojy keeps this page (README.md) up to date from the code after each check."}</p>
      {parts}
    </div>
  );
}
