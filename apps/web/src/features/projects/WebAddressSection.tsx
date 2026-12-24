/**
 * Step 34: a web address for a bot that serves a page or receives webhooks.
 * The bot listens on the port in its PORT variable; KojyAI forwards
 * <site>/b/<bot id>/ there, with an optional password.
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";

interface Props { project: { id: string; web: { on: boolean; locked: boolean; path: string; idPath: string; siteUrl?: string | null; siteDomain?: string | null; name: string | null; suggestedName: string; port: number } } }

export function WebAddressSection({ project }: Props) {
  const utils = trpc.useUtils();
  const set = trpc.projects.setWeb.useMutation({ onSuccess: () => { void utils.projects.get.invalidate({ id: project.id }); setPassword(""); } });
  const [password, setPassword] = useState("");
  const [name, setName] = useState(project.web.name ?? project.web.suggestedName);
  const [copied, setCopied] = useState(false);
  const setName_ = trpc.projects.setWebName.useMutation({ onSuccess: () => { void utils.projects.get.invalidate({ id: project.id }); } });
  // Its own address when the server has one (its own website: YouTube and map players work there), else /b/<name>/.
  const pathUrl = `${window.location.origin}${project.web.path}`;
  const url = project.web.siteUrl ?? pathUrl;
  const domain = project.web.siteDomain ?? null;
  const cleaned = name.trim().toLowerCase();
  const copy = () => { void navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); };
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-ink">Web address</h2>
      <p className="text-xs text-ink-3">For bots that show a web page or receive webhooks. Listen on <span className="font-mono">0.0.0.0</span> at the port in the <span className="font-mono">PORT</span> variable ({project.web.port}); use relative links. No keep-alive pages needed: KojyAI keeps the bot running.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={project.web.on} disabled={set.isPending} onChange={(e) => set.mutate({ id: project.id, on: e.target.checked })} />
        Give this bot a web address
      </label>
      {project.web.on && (
        <>
          <p className="text-sm flex flex-wrap items-center gap-2">
            <a href={url} target="_blank" rel="noreferrer" className="font-mono text-co-ink hover:underline break-all">{url}</a>
            <button type="button" onClick={copy} className="px-2 py-0.5 rounded-md border border-line-strong text-xs">{copied ? "Copied" : "Copy"}</button>
          </p>
          {domain && <p className="text-xs text-ink-3">Also works at <span className="font-mono break-all">{pathUrl}</span>, but videos and maps from other sites (YouTube, Google Maps) only play at the link above.</p>}
          <div className="space-y-1">
            <label htmlFor="web-name" className="text-xs font-medium text-ink-2">Custom link</label>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-mono text-ink-3 break-all">{domain ? "https://" : `${window.location.origin}/b/`}</span>
              <input id="web-name" value={name} maxLength={40} spellCheck={false} autoCapitalize="none" autoCorrect="off"
                onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
                className="w-44 px-3 py-1.5 rounded-lg border border-line-strong bg-transparent font-mono" />
              {domain && <span className="font-mono text-ink-3 break-all">.{domain}</span>}
              <button type="button" disabled={cleaned.length < 3 || cleaned === project.web.name || setName_.isPending}
                onClick={() => setName_.mutate({ id: project.id, name: cleaned })}
                className="px-3 py-1.5 rounded-lg border border-line-strong disabled:opacity-50">Save link</button>
              {project.web.name && <button type="button" disabled={setName_.isPending}
                onClick={() => { setName_.mutate({ id: project.id, name: null }); setName(project.web.suggestedName); }}
                className="px-3 py-1.5 rounded-lg border border-line-strong">Use the id link</button>}
            </div>
            <p className="text-xs text-ink-3">3–40 lowercase letters, numbers and dashes.{project.web.name ? <> The id link <span className="font-mono break-all">{domain ? `https://${project.web.idPath.split("/")[2]}.${domain}/` : project.web.idPath}</span> still works.</> : null}</p>
            {setName_.error && <p className="text-xs text-red-700">{setName_.error.message}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={project.web.locked ? "New password" : "Password (optional)"} aria-label="Password for the website" minLength={6}
              className="px-3 py-1.5 rounded-lg border border-line-strong bg-transparent" />
            <button type="button" disabled={password.length < 6 || set.isPending} onClick={() => set.mutate({ id: project.id, on: true, password })}
              className="px-3 py-1.5 rounded-lg border border-line-strong disabled:opacity-50">{project.web.locked ? "Change password" : "Set password"}</button>
            {project.web.locked && <button type="button" disabled={set.isPending} onClick={() => set.mutate({ id: project.id, on: true, password: null })}
              className="px-3 py-1.5 rounded-lg border border-line-strong">Remove password</button>}
          </div>
          <p className="text-xs text-ink-3">{project.web.locked ? "🔒 Visitors need the password (any user name)." : "Anyone with the link can open it."} Restart the bot after turning this on so it gets KOJY_WEB_URL.</p>
        </>
      )}
      {set.error && <p className="text-xs text-red-700">{set.error.message}</p>}
    </section>
  );
}
