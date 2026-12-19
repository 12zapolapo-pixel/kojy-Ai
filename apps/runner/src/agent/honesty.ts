/**
 * Kojy said a page works while its own last check of that page still showed
 * it broken (a video that won't play, an error on the page, failed requests).
 * The reply is held back once and Kojy is asked to fix it or say what fails.
 * OWNERSHIP: apps/runner/agent
 */

/** Tools whose output is a check of a bot's web page. */
export const PAGE_CHECK_TOOLS = new Set(["screenshot", "record_page"]);

/** ✗ lines about looks, not about something being broken (those don't make "it works" untrue). */
const COSMETIC = /hard to read|smaller than 12px|scrolls sideways|No <meta name="viewport">/;

/** The ✗ lines of a page check that say something is broken. */
export function brokenLines(check: string): string[] {
  return check.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("✗") && !COSMETIC.test(l));
}

const CLAIM = /\b(?:(?:is |are |now |all )?fixed|works(?: now| again| fine| perfectly| correctly)?|(?:is |are |now )working|working (?:now|again|fine|perfectly|correctly)|plays|(?:is |are |now )playing|loads (?:now|fine|correctly)|resolved|up and running|should (?:now )?work)\b/i;
const NEGATED = /\b(?:not|n't|never|no longer|still not)\s+(?:\w+\s+)?$/i;
const ADMITS = /\b(?:still (?:fails?|failing|broken|shows?|doesn't|does not|won't|can't|isn't|errors?)|(?:doesn't|does not|won't|will not|can't|cannot|isn't|is not|aren't|are not) (?:play|work|load|be played|be fixed|playing|working|loading)|(?:is |are |was |were |gets? )?blocked|fails? to (?:play|load)|not (?:fixed|playing|working|loading)|couldn't (?:fix|get))\b/i;

/** The reply says it works, and doesn't also say what still fails. */
export function claimsItWorks(reply: string): boolean {
  if (ADMITS.test(reply)) return false;
  const re = new RegExp(CLAIM.source, "gi");
  for (let m = re.exec(reply); m; m = re.exec(reply)) {
    if (!NEGATED.test(reply.slice(Math.max(0, m.index - 24), m.index))) return true;
  }
  return false;
}

/**
 * The note to send back when the reply says it works but the last page check
 * still shows it broken; null when the reply may go to the owner.
 */
export function pageClaimGate(lastCheck: string | null, reply: string): string | null {
  if (!lastCheck) return null;
  const broken = brokenLines(lastCheck);
  if (!broken.length || !claimsItWorks(reply)) return null;
  return "[app] Your reply says it works, but your last page check still shows it broken:\n" +
    broken.slice(0, 8).map((l) => l.slice(0, 400)).join("\n") +
    "\nEither fix that now and run the same check again until it comes back without these ✗ lines, or tell the owner plainly what still fails and why. " +
    "Never say it's fixed, working or playing while your own check shows it isn't.";
}
