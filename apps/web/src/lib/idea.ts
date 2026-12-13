/** Step 38: an idea typed on the home page before signing up becomes the first bot's description. */
export const IDEA_KEY = "kojy:idea";

export function pendingIdea(): string {
  try { return localStorage.getItem(IDEA_KEY) ?? ""; } catch { return ""; }
}

export function clearIdea(): void {
  try { localStorage.removeItem(IDEA_KEY); } catch { /* private mode */ }
}
