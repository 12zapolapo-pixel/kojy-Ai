/**
 * Step 41: Settings → Security: two-step sign-in (authenticator app and
 * recovery codes), the devices you're signed in on, and your account's activity.
 */
import { useEffect, useState } from "react";
import { trpc } from "../../lib/trpc";
import { useAuthStore } from "../../state/authStore";

const box = "p-6 bg-white border border-line rounded-[18px]";
const input = "h-10 px-3 rounded-[10px] border border-line-strong bg-white text-sm text-ink";
const primary = "h-10 px-4 rounded-[10px] bg-co text-white text-sm font-semibold disabled:opacity-50";
const line = "h-9 px-3.5 rounded-[10px] border border-line-strong text-sm font-semibold text-ink";
const h2 = "font-display text-xl font-bold tracking-[-0.01em] text-ink";
const err = "text-sm text-[#B42323]";

function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void import("qrcode").then((q) => q.toDataURL(text, { margin: 1, width: 200 })).then((u) => { if (alive) setSrc(u); }).catch(() => undefined);
    return () => { alive = false; };
  }, [text]);
  return src ? <img src={src} width={200} height={200} alt="QR code to scan with your authenticator app" className="rounded-lg border border-line bg-white" /> : <div className="w-[200px] h-[200px]" />;
}

function Codes({ codes }: { codes: string[] }) {
  const text = codes.join("\n");
  return (
    <div className="space-y-2" data-testid="recovery-codes">
      <p className="text-sm text-ink"><b>Save these recovery codes</b> somewhere safe. Each one signs you in once if you lose your phone. They won't be shown again.</p>
      <pre className="p-3 rounded-lg bg-[#F1F2F5] text-sm grid grid-cols-2 gap-x-6 w-fit">{codes.map((c) => <span key={c}>{c}</span>)}</pre>
      <div className="flex gap-2">
        <button type="button" className={line} onClick={() => void navigator.clipboard?.writeText(text)}>Copy</button>
        <a className={`${line} inline-flex items-center`} download="kojyai-recovery-codes.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}>Download</a>
      </div>
    </div>
  );
}

export function TwoStepCard() {
  const utils = trpc.useUtils();
  const status = trpc.auth.twoFactorStatus.useQuery();
  const start = trpc.auth.twoFactorStart.useMutation();
  const enable = trpc.auth.twoFactorEnable.useMutation({ onSuccess: () => void utils.auth.twoFactorStatus.invalidate() });
  const disable = trpc.auth.twoFactorDisable.useMutation({ onSuccess: () => { setPassword(""); setCode(""); void utils.auth.twoFactorStatus.invalidate(); } });
  const fresh = trpc.auth.newRecoveryCodes.useMutation({ onSuccess: () => void utils.auth.twoFactorStatus.invalidate() });
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const s = status.data;
  const codes = enable.data?.recoveryCodes ?? fresh.data?.recoveryCodes;

  return (
    <section className={box} data-testid="two-step">
      <h2 className={h2}>Two-step sign-in</h2>
      <p className="mt-0.5 text-sm text-ink-2">
        {s?.on ? `On. Signing in asks for a code from your authenticator app. ${s.recoveryLeft} recovery code${s.recoveryLeft === 1 ? "" : "s"} left.`
          : "Off. Turn it on so a stolen password isn't enough to get into your bots."}
      </p>
      <div className="mt-4 space-y-4">
        {codes && <Codes codes={codes} />}

        {s && !s.on && !start.data && (
          <button className={primary} onClick={() => start.mutate()} disabled={start.isPending}>Turn on</button>
        )}
        {s && !s.on && start.data && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); enable.mutate({ code }); }}>
            <p className="text-sm text-ink">1. Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).</p>
            <Qr text={start.data.url} />
            <p className="text-xs text-ink-3">Can't scan? Type this key: <code className="select-all break-all">{start.data.secret}</code></p>
            <label className="block text-sm text-ink">2. Enter the 6-digit code it shows
              <input className={`${input} block mt-1 w-40`} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" aria-label="Code from the app" />
            </label>
            <button className={primary} disabled={code.trim().length !== 6 || enable.isPending}>Turn on</button>
            {enable.error && <p className={err} role="alert">{enable.error.message}</p>}
          </form>
        )}

        {s?.on && (
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm font-semibold text-ink">New recovery codes or turn off</summary>
            <div className="flex flex-wrap items-end gap-2 mt-3">
              <input className={input} placeholder="Code from the app" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code from the app or a recovery code" autoComplete="one-time-code" />
              <button type="button" className={line} disabled={code.trim().length < 6} onClick={() => fresh.mutate({ code })}>New recovery codes</button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <input className={input} type="password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Your password" autoComplete="current-password" />
              <button type="button" className={`${line} text-[#B42323]`} disabled={!password || code.trim().length < 6} onClick={() => disable.mutate({ password, code })}>Turn off</button>
            </div>
            {(fresh.error ?? disable.error) && <p className={err} role="alert">{(fresh.error ?? disable.error)!.message}</p>}
          </details>
        )}
      </div>
    </section>
  );
}

const ago = (d: Date | string) => {
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  return s < 120 ? "just now" : s < 7200 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};

export function DevicesCard() {
  const utils = trpc.useUtils();
  const devices = trpc.auth.devices.useQuery();
  const one = trpc.auth.signOutDevice.useMutation({ onSuccess: (r) => { if (r.wasThisDevice) void useAuthStore.getState().logout(); else void utils.auth.devices.invalidate(); } });
  const others = trpc.auth.signOutOthers.useMutation({ onSuccess: () => void utils.auth.devices.invalidate() });
  const list = devices.data ?? [];
  return (
    <section className={box} data-testid="devices">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-0">
          <h2 className={h2}>Signed-in devices</h2>
          <p className="mt-0.5 text-sm text-ink-2">Don't recognize one? Sign it out, then change your password.</p>
        </div>
        {list.length > 1 && <button className={line} onClick={() => others.mutate()} disabled={others.isPending}>Sign out all others</button>}
      </div>
      <ul className="mt-4 divide-y divide-line">
        {list.map((d) => (
          <li key={d.id} className="py-3 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-ink">{d.name}{d.current && <span className="ml-2 text-xs font-normal text-[#17703A]">this device</span>}</p>
              <p className="text-[13px] text-ink-2">{d.ip ?? "unknown address"} · signed in {ago(d.signedInAt)} · last used {ago(d.lastSeenAt)}</p>
            </div>
            <button className={line} onClick={() => one.mutate({ id: d.id })}>Sign out</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const KINDS = [
  { id: "all", label: "Everything" }, { id: "sign_ins", label: "Sign-ins" }, { id: "security", label: "Security" },
  { id: "bots", label: "Bot changes" }, { id: "team", label: "Team" },
] as const;

export function ActivityCard() {
  const [kind, setKind] = useState<typeof KINDS[number]["id"]>("all");
  const [days, setDays] = useState(30);
  const rows = trpc.auth.myActivity.useQuery({ kind, days, limit: 50 });
  return (
    <section className={box} data-testid="account-activity">
      <h2 className={h2}>Account activity</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        <select className={input} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Show">
          {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
        <select className={input} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Last {d === 1 ? "day" : `${d} days`}</option>)}
        </select>
      </div>
      {rows.data?.length ? (
        <ul className="mt-4 space-y-1.5">
          {rows.data.map((r) => (
            <li key={r.id} className="text-sm text-ink flex flex-wrap gap-x-3">
              <time className="text-ink-3 tabular-nums" dateTime={new Date(r.at).toISOString()}>{new Date(r.at).toLocaleString()}</time>
              <span>{r.what}</span>
              {(r.device || r.ip) && <span className="text-ink-3">{[r.device, r.ip].filter(Boolean).join(" · ")}</span>}
            </li>
          ))}
        </ul>
      ) : <p className="mt-4 text-sm text-ink-3">{rows.isLoading ? "Loading…" : "Nothing in this period."}</p>}
    </section>
  );
}
