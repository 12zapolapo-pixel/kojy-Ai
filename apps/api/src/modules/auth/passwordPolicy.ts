/**
 * Security plan S1: rules for NEW passwords (sign-up, reset, change). Existing
 * passwords keep working; signing in never checks these.
 *
 * - At least 12 characters (NIST SP 800-63B allows 8, but 12 is the plan's floor).
 * - Not a well-known password, or one with a common password and a few digits
 *   or symbols tacked on ("password1234!", "qwerty123456").
 * - Not one repeated character or a simple run ("aaaaaaaaaaaa", "123456789012").
 * - Doesn't contain the account's email name or username.
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** The most common passwords and the words they're built from (lower case). */
const COMMON = new Set([
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "123456", "12345678", "123456789", "1234567890", "qwerty", "qwertyuiop",
  "asdfghjkl", "zxcvbnm", "azerty", "abc123", "111111", "000000", "iloveyou", "admin", "administrator", "welcome",
  "letmein", "monkey", "dragon", "football", "baseball", "soccer", "basketball", "master", "superman", "batman",
  "sunshine", "princess", "shadow", "starwars", "whatever", "trustno1", "freedom", "michael", "jennifer", "computer",
  "internet", "secret", "changeme", "default", "login", "hello", "charlie", "pokemon", "minecraft", "roblox", "fortnite",
  "discord", "telegram", "kojy", "kojyai", "highrise", "google", "facebook", "instagram", "samsung", "iphone", "apple",
  "liverpool", "chelsea", "arsenal", "barcelona", "realmadrid", "manchester", "summer", "winter", "spring", "autumn",
  "loveyou", "lovely", "ashley", "jordan", "hunter", "killer", "pepper", "ginger", "cookie", "chocolate", "banana",
  "qazwsx", "1q2w3e4r", "1qaz2wsx", "zaq12wsx", "q1w2e3r4", "passwordpassword", "qwertyqwerty", "asdfasdf",
]);

function base(word: string): string {
  // Strip what people tack on: digits, symbols and a trailing year.
  return word.toLowerCase().replace(/[^a-z@0]+$/g, "").replace(/^[^a-z]+/g, "");
}

/** Why this new password isn't good enough, or null when it's fine. */
export function passwordProblem(password: string, about: { email?: string; username?: string } = {}): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  if (/^(.)\1+$/.test(password)) return "That's one character repeated. Pick something harder to guess.";
  if (isRun(lower)) return "That's a simple run of keys or numbers. Pick something harder to guess.";
  if (COMMON.has(lower) || COMMON.has(base(lower))) return "That's one of the most common passwords. Pick something harder to guess.";
  // A common password repeated or doubled up ("qwertyqwerty12").
  for (const w of COMMON) {
    if (w.length >= 6 && lower.replace(new RegExp(escape(w), "g"), "").replace(/[^a-z]/g, "").length === 0 && lower.includes(w)) {
      return "That's built from a very common password. Pick something harder to guess.";
    }
  }
  const name = about.email?.split("@")[0]?.toLowerCase();
  if (name && name.length >= 4 && lower.includes(name)) return "Don't use your email name in your password.";
  const user = about.username?.toLowerCase();
  if (user && user.length >= 4 && lower.includes(user)) return "Don't use your username in your password.";
  return null;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ROWS = ["0123456789012345678901234567890", "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz", "qwertyuiopqwertyuiopqwertyuiop", "asdfghjklasdfghjklasdfghjkl", "zxcvbnmzxcvbnmzxcvbnm"];
function isRun(lower: string): boolean {
  const rev = [...lower].reverse().join("");
  return ROWS.some((r) => r.includes(lower) || r.includes(rev));
}
