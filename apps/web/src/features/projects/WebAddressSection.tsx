/**
 * Step 34: a web address for a bot that serves a page or receives webhooks.
 * The bot listens on the port in its PORT variable; KojyAI forwards
 * <site>/b/<bot id>/ there, with an optional password.
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";

interface Props { project: { id: string; web: { on: boolean; locked: boolean; path: string; port: number } } }

export function WebAddressSection({ project }: Props) {
  const utils = trpc.useUtils();
  const set = trpc.projects.setWeb.useMutation({ onSuccess: () => { void utils.projects.get.invalidate({ id: project.id }); setPassword(""); } });
  const [password, setPassword] = useState("");
  const url = `${window.location.origin}${project.web.path}`;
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
          <p className="text-sm"><a href={url} target="_blank" rel="noreferrer" className="font-mono text-co-ink hover:underline break-all">{url}</a></p>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={project.web.locked ? "New password" : "Password (optional)"} minLength={6}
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
