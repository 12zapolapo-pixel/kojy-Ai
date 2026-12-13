/**
 * Step 40: the Team tab. Invite people by email as owner, editor or viewer,
 * change roles, remove people, and see who changed what.
 *   owner  — everything, including the team itself
 *   editor — use Kojy, edit code, run and stop bots (not delete them)
 *   viewer — status and logs only
 */
import { useState } from "react";
import { trpc } from "../../lib/trpc";

const ROLES = [
  { id: "owner", label: "Owner", help: "Everything, including the team" },
  { id: "editor", label: "Editor", help: "Edit, run and stop bots" },
  { id: "viewer", label: "Viewer", help: "See status and logs" },
] as const;
type Role = typeof ROLES[number]["id"];

const box = "p-6 bg-white border border-line rounded-[18px]";
const input = "h-10 px-3 rounded-[10px] border border-line-strong bg-white text-sm text-ink";
const btn = "h-9 px-3.5 rounded-[10px] text-sm font-semibold";

export function TeamSettings() {
  const utils = trpc.useUtils();
  const team = trpc.team.get.useQuery();
  const activity = trpc.team.activity.useQuery({ limit: 40 }, { refetchInterval: 60_000 });
  const refresh = () => { void utils.team.invalidate(); };
  const invite = trpc.team.invite.useMutation({ onSuccess: (r) => { setNote(r.status === "added" ? `${email} was added.` : r.status === "already" ? `${email} is already in the team.` : `Invite saved. ${email} joins when they sign up with that email.`); setEmail(""); refresh(); } });
  const setRole = trpc.team.setRole.useMutation({ onSuccess: refresh });
  const remove = trpc.team.remove.useMutation({ onSuccess: refresh });
  const cancel = trpc.team.cancelInvite.useMutation({ onSuccess: refresh });
  const rename = trpc.team.rename.useMutation({ onSuccess: () => { setName(null); refresh(); void utils.team.mine.invalidate(); } });
  const leave = trpc.team.leave.useMutation({ onSuccess: () => { window.location.assign("/studio"); } });
  const [email, setEmail] = useState("");
  const [role, setRoleChoice] = useState<Role>("editor");
  const [note, setNote] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const t = team.data;
  if (team.isLoading) return <p className="text-sm text-ink-2">Loading…</p>;
  if (!t) return <p className="text-sm text-[#B42323]">Couldn't load your team.</p>;
  const owner = t.myRole === "owner";
  const error = invite.error ?? setRole.error ?? remove.error ?? rename.error ?? leave.error;

  return (
    <div className="space-y-5" data-testid="team-settings">
      <section className={box}>
        <div className="flex flex-wrap items-center gap-3">
          {name === null ? (
            <h2 className="font-display text-xl font-bold text-ink flex-1">{t.name}</h2>
          ) : (
            <input aria-label="Team name" className={`${input} flex-1`} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          )}
          {owner && (name === null
            ? <button className={`${btn} border border-line-strong`} onClick={() => setName(t.name)}>Rename</button>
            : <button className={`${btn} bg-co text-white`} onClick={() => rename.mutate({ name: name.trim() })} disabled={!name.trim()}>Save</button>)}
        </div>
        <p className="mt-1 text-sm text-ink-2">
          You're {t.myRole === "owner" ? "an owner" : t.myRole === "editor" ? "an editor" : "a viewer"} here. Everyone in a team shares its bots.
        </p>

        <ul className="mt-5 divide-y divide-line" aria-label="Members">
          {t.members.map((m) => (
            <li key={m.userId} className="py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-ink truncate">{m.displayName || m.username}{m.userId === t.me && <span className="ml-1.5 text-ink-3 font-normal">(you)</span>}</p>
                {m.email && <p className="text-[13px] text-ink-2 truncate">{m.email}</p>}
              </div>
              {owner ? (
                <select aria-label={`Role for ${m.username}`} className={input} value={m.teamRole}
                  onChange={(e) => setRole.mutate({ userId: m.userId, teamRole: e.target.value as Role })}>
                  {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
              ) : <span className="text-sm text-ink-2 capitalize">{m.teamRole}</span>}
              {owner && m.userId !== t.me && (
                <button className={`${btn} text-[#B42323] hover:bg-[#FDF3F3]`} onClick={() => { if (confirm(`Remove ${m.username} from the team?`)) remove.mutate({ userId: m.userId }); }}>Remove</button>
              )}
            </li>
          ))}
          {t.invites.map((i) => (
            <li key={`i${i.id}`} className="py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm text-ink truncate">{i.email}</p>
                <p className="text-[13px] text-ink-3">Invited as {i.teamRole}, hasn't signed up yet</p>
              </div>
              <button className={`${btn} border border-line-strong`} onClick={() => cancel.mutate({ id: i.id })}>Cancel invite</button>
            </li>
          ))}
        </ul>

        {owner && (
          <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setNote(null); invite.mutate({ email: email.trim(), teamRole: role }); }}>
            <label className="flex-1 min-w-[220px]">
              <span className="block mb-1.5 text-sm font-semibold text-ink">Invite by email</span>
              <input type="email" required className={`${input} w-full`} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="friend@example.com" />
            </label>
            <select aria-label="Role for the invite" className={input} value={role} onChange={(e) => setRoleChoice(e.target.value as Role)}>
              {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}: {r.help}</option>)}
            </select>
            <button type="submit" className={`${btn} h-10 bg-co text-white`} disabled={invite.isPending}>Invite</button>
          </form>
        )}
        {note && <p className="mt-3 text-sm text-ink" role="status">{note}</p>}
        {error && <p className="mt-3 text-sm text-[#B42323]" role="alert">{error.message}</p>}
        {!owner && (
          <button className={`${btn} mt-4 border border-line-strong`} onClick={() => { if (confirm("Leave this team? You'll lose access to its bots.")) leave.mutate(); }}>Leave team</button>
        )}
      </section>

      <section className={box}>
        <h2 className="font-display text-xl font-bold text-ink">Who changed what</h2>
        <p className="mt-0.5 text-sm text-ink-2">Changes made while more than one person is in the team.</p>
        {activity.data?.length ? (
          <ul className="mt-4 space-y-2" aria-label="Team activity">
            {activity.data.map((a) => (
              <li key={a.id} className="text-sm text-ink flex gap-2">
                <time className="text-ink-3 tabular-nums shrink-0" dateTime={new Date(a.createdAt).toISOString()}>{new Date(a.createdAt).toLocaleString()}</time>
                <span><b>{a.who}</b> {a.what}{a.bot && <> on <a className="underline" href={`/studio/p/${a.botId}`}>{a.bot}</a></>}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-4 text-sm text-ink-3">Nothing yet.</p>}
      </section>
    </div>
  );
}

/** Step 40: moves between the teams you're in (shown only when you're in more than one). */
export function TeamSwitcher({ collapsed }: { collapsed: boolean }) {
  const mine = trpc.team.mine.useQuery(undefined, { staleTime: 60_000 });
  const sw = trpc.auth.switchOrg.useMutation({ onSuccess: () => window.location.assign("/studio") });
  const d = mine.data;
  if (!d || d.teams.length < 2 || collapsed) return null;
  return (
    <label className="block mx-3 mb-2">
      <span className="sr-only">Team</span>
      <select className="w-full h-9 px-2 rounded-lg border border-line bg-white text-sm text-ink" value={d.current ?? ""}
        onChange={(e) => sw.mutate({ orgId: e.target.value })} aria-label="Switch team">
        {d.teams.map((t) => <option key={t.id} value={t.id}>{t.name}{t.teamRole !== "owner" ? ` (${t.teamRole})` : ""}</option>)}
      </select>
    </label>
  );
}
