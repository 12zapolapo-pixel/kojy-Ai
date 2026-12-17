/**
 * Signed links for the pictures and videos Kojy makes for a bot's owner. The
 * website shows them with plain <img>/<video> tags, which can't send the
 * sign-in token, so each link carries its own proof: an HMAC of the bot, the
 * file and an expiry, made with a key derived from ENCRYPTION_KEY (its own
 * label, never the key itself). The API makes links when it lists the chat
 * and checks them when the browser asks for the file.
 * OWNERSHIP: packages/shared/src/crypto
 */

import { createHash, createHmac, timingSafeEqual } from "crypto";

function mediaKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) throw new Error("ENCRYPTION_KEY must be set (64 hex characters) for media links.");
  return createHash("sha256").update(`kojy-media-link:${hex}`).digest();
}

const mac = (uuid: string, rel: string, exp: number) => createHmac("sha256", mediaKey()).update(`${uuid}\n${rel}\n${exp}`).digest("hex");

/** Query string (without "?") that makes /media/<uuid>?… valid for `ttlSeconds`. */
export function signMediaLink(uuid: string, rel: string, ttlSeconds = 24 * 3600, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `p=${encodeURIComponent(rel)}&exp=${exp}&sig=${mac(uuid, rel, exp)}`;
}

/** Whether the link's proof matches and hasn't expired. */
export function checkMediaLink(uuid: string, rel: string, exp: string | undefined, sig: string | undefined, now = Date.now()): boolean {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(mac(uuid, rel, e), "hex"), Buffer.from(sig, "hex"));
}
