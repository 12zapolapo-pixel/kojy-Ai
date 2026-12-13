/**
 * Step 38: three steps, the first time someone opens a bot — where to talk
 * to Kojy, how to run it, and where the checks are. Shown once per browser.
 */
import { useState } from "react";

const KEY = "kojy:tour-done";
const STEPS = [
  { title: "1. Chat with Kojy", body: "Say what the bot should do, or what to change. Kojy writes the code, tests it and tells you what it did. Paste an error and it fixes it." },
  { title: "2. Run it", body: "When Kojy asks, add the bot's secrets (its token). Then press Run: the bot starts and stays up while you're away. The Console tab shows what it prints." },
  { title: "3. Checks", body: "The report card tests every command in a test room before real people use it. Red lines say what's wrong; ask Kojy to fix them." },
];

function seen(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return true; }
}

export function FirstTour() {
  const [step, setStep] = useState(() => (seen() ? -1 : 0));
  if (step < 0) return null;
  const done = () => { try { localStorage.setItem(KEY, "1"); } catch { /* private mode */ } setStep(-1); };
  const s = STEPS[step]!;
  return (
    <div role="dialog" aria-label="Getting started" className="fixed z-40 bottom-5 right-5 w-[min(360px,calc(100vw-2.5rem))] p-5 bg-white border border-line rounded-[16px] shadow-[0_18px_40px_-18px_rgba(16,24,40,0.45)]">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-[17px] font-bold text-ink">{s.title}</h2>
        <button type="button" onClick={done} className="text-sm text-ink-3 hover:text-ink" aria-label="Close the tour">✕</button>
      </div>
      <p className="mt-2 text-[14px] leading-snug text-ink-2">{s.body}</p>
      <div className="mt-4 flex items-center gap-2">
        <span className="flex gap-1 mr-auto" aria-hidden="true">{STEPS.map((_, i) => <span key={i} className={`w-1.5 h-1.5 rounded-full ${i === step ? "bg-co" : "bg-line-strong"}`} />)}</span>
        {step > 0 && <button type="button" onClick={() => setStep(step - 1)} className="px-3 h-9 rounded-[9px] text-sm font-semibold text-ink-2">Back</button>}
        {step < STEPS.length - 1
          ? <button type="button" onClick={() => setStep(step + 1)} className="px-4 h-9 rounded-[9px] bg-co text-white text-sm font-semibold">Next</button>
          : <button type="button" onClick={done} className="px-4 h-9 rounded-[9px] bg-co text-white text-sm font-semibold">Got it</button>}
      </div>
    </div>
  );
}
