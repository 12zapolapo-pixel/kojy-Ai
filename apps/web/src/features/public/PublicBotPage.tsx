/**
 * Step 40: a bot's public page at /bot/<slug>, for the people who use it.
 * Name, about, commands, live status, 30-day uptime and an invite link.
 * Anyone can open it; it never shows code, logs or who owns the bot.
 */
import { useEffect } from "react";
import { useParams, Link } from "react-router-dom";
import { trpc } from "../../lib/trpc";

const APP: Record<string, string> = { discord: "Discord", telegram: "Telegram", highrise: "Highrise" };

export default function PublicBotPage() {
  const { slug = "" } = useParams();
  const bot = trpc.public.bot.useQuery({ slug }, { refetchInterval: 30_000, retry: false });
  const d = bot.data;
  useEffect(() => { if (d) document.title = `${d.name} · KojyAI`; }, [d]);

  return (
    <main className="min-h-screen bg-[#F6F7FB] text-ink">
      <div className="max-w-[720px] mx-auto px-5 py-12">
        {bot.isLoading && <p className="text-ink-2">Loading…</p>}
        {bot.error && (
          <div className="p-6 bg-white border border-line rounded-[18px]">
            <h1 className="font-display text-2xl font-bold">Bot not found</h1>
            <p className="mt-2 text-ink-2">There's no public bot at this address. It may have been made private.</p>
          </div>
        )}
        {d && (
          <article className="p-7 bg-white border border-line rounded-[18px] space-y-6" data-testid="public-bot">
            <header className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-3xl font-bold tracking-[-0.01em] flex-1 min-w-0 break-words">{d.name}</h1>
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-semibold ${d.online ? "bg-[#E8F7EE] text-[#17703A]" : "bg-[#F1F2F5] text-ink-2"}`}
                role="status" aria-live="polite">
                <span className={`w-2 h-2 rounded-full ${d.online ? "bg-[#22A559]" : "bg-[#9AA1AE]"}`} aria-hidden />
                {d.status}
              </span>
            </header>
            <p className="text-sm text-ink-2">
              {d.platform ? `A ${APP[d.platform]} bot` : "A bot"}
              {d.uptime30d !== null && <> · {(d.uptime30d * 100).toFixed(d.uptime30d > 0.999 ? 2 : 1)}% up in the last 30 days</>}
            </p>
            {d.about && <p className="whitespace-pre-wrap leading-relaxed">{d.about}</p>}
            {d.commands.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-ink-2 uppercase tracking-wide">Commands</h2>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {d.commands.map((c) => <li key={c}><code className="px-2 py-1 rounded-md bg-[#F1F2F5] text-sm">{c}</code></li>)}
                </ul>
              </section>
            )}
            {d.invite && (
              <a href={d.invite} target="_blank" rel="noopener noreferrer nofollow"
                className="inline-flex items-center h-11 px-5 rounded-[12px] bg-co text-white font-semibold">
                {d.platform === "discord" ? "Add to Discord" : d.platform === "telegram" ? "Open in Telegram" : "Open"}
              </a>
            )}
          </article>
        )}
        <p className="mt-8 text-center text-sm text-ink-3">Made with <Link to="/" className="underline">KojyAI</Link></p>
      </div>
    </main>
  );
}
