/** Step 40: the bot's public page (/bot/<slug>): on/off, its address, about text and invite link. */
import { useState } from "react";
import { trpc } from "../../lib/trpc";

interface Props { project: { id: string; name: string; publicPage: { slug: string; about: string; invite: string } | null } }

export function PublicPageSection({ project }: Props) {
  const utils = trpc.useUtils();
  const p = project.publicPage;
  const [slug, setSlug] = useState(p?.slug ?? "");
  const [about, setAbout] = useState(p?.about ?? "");
  const [invite, setInvite] = useState(p?.invite ?? "");
  const save = trpc.projects.setPublic.useMutation({
    onSuccess: (r) => { if (r.slug) setSlug(r.slug); void utils.projects.get.invalidate({ id: project.id }); },
  });
  const field = "w-full px-3 py-1.5 rounded-lg border border-line-strong bg-transparent text-sm";
  const url = p ? `${window.location.origin}/bot/${p.slug}` : null;

  return (
    <section className="space-y-2" data-testid="public-page-section">
      <h2 className="text-sm font-medium text-ink">Public page</h2>
      <p className="text-xs text-ink-3">A page anyone can open with the bot's name, what it does, its commands and whether it's online. Never its code, logs or secrets.</p>
      {url && <p className="text-sm">Live at <a className="underline break-all" href={url} target="_blank" rel="noreferrer">{url}</a></p>}
      <div className="grid gap-2 max-w-xl">
        <label className="text-xs text-ink-2">Address
          <div className="flex items-center gap-1"><span className="text-ink-3 text-sm">/bot/</span>
            <input className={field} value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder="leave empty to use the bot's name" maxLength={50} />
          </div>
        </label>
        <label className="text-xs text-ink-2">About
          <textarea className={field} rows={3} value={about} onChange={(e) => setAbout(e.target.value)} maxLength={2000} placeholder="What the bot does, in a few lines" />
        </label>
        <label className="text-xs text-ink-2">Invite link (optional)
          <input className={field} value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="https://discord.com/oauth2/authorize?client_id=…" maxLength={300} />
        </label>
      </div>
      <div className="flex gap-2">
        <button className="px-3 py-1.5 rounded-lg bg-co text-white text-sm" disabled={save.isPending}
          onClick={() => save.mutate({ id: project.id, slug: slug.trim(), about, invite: invite.trim() })}>{p ? "Save" : "Make public"}</button>
        {p && <button className="px-3 py-1.5 rounded-lg border border-line-strong text-sm" onClick={() => save.mutate({ id: project.id, slug: null })}>Make private</button>}
      </div>
      {save.error && <p className="text-sm text-[#B42323]" role="alert">{save.error.message}</p>}
    </section>
  );
}
