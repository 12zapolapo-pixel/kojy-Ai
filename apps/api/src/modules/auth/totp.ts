/**
 * Step 41: two-step sign-in with an authenticator app (TOTP, RFC 6238:
 * 6 digits, 30 seconds, SHA-1, what every authenticator app uses) and
 * one-time recovery codes.
 * OWNERSHIP: apps/api/src/modules/auth
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("not base32");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** A new secret (160 bits), base32 as authenticator apps expect. */
export const newTotpSecret = (): string => base32Encode(randomBytes(20));

export function totpAt(secret: string, timeMs: number, step = 30, digits = 6): string {
  const counter = Math.floor(timeMs / 1000 / step);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1]! & 0xf;
  const n = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(n % 10 ** digits).padStart(digits, "0");
}

/**
 * Whether the code is right now, or one step either side (phones' clocks
 * drift). Returns the step it matched so a code can't be used twice.
 */
export function checkTotp(secret: string, code: string, nowMs = Date.now()): number | null {
  const c = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  for (const d of [0, -1, 1]) {
    const t = nowMs + d * 30_000;
    const want = Buffer.from(totpAt(secret, t));
    if (timingSafeEqual(want, Buffer.from(c))) return Math.floor(t / 30_000);
  }
  return null;
}

export function otpauthUrl(secret: string, account: string, issuer = "KojyAI"): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Ten recovery codes like "k7q2-m9xd", and their hashes (only the hashes are kept). */
export function newRecoveryCodes(n = 10): { codes: string[]; hashes: string[] } {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const codes = Array.from({ length: n }, () => {
    const b = randomBytes(8);
    const s = Array.from(b, (x) => alphabet[x % alphabet.length]).join("");
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
  return { codes, hashes: codes.map(hashRecovery) };
}

export const hashRecovery = (code: string): string =>
  createHash("sha256").update(code.trim().toLowerCase().replace(/\s/g, "")).digest("hex");

/** Looks like a recovery code rather than a 6-digit code. */
export const isRecoveryShape = (code: string): boolean => /^[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(code.trim());
