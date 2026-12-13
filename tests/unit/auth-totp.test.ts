import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, checkTotp, hashRecovery, isRecoveryShape, newRecoveryCodes, newTotpSecret, otpauthUrl, totpAt } from "../../apps/api/src/modules/auth/totp.js";

// RFC 6238 test secret "12345678901234567890" (SHA-1), last 6 digits of the 8-digit vectors.
const RFC = base32Encode(Buffer.from("12345678901234567890"));

describe("two-step sign-in codes (step 41)", () => {
  it("matches the RFC 6238 vectors", () => {
    expect(totpAt(RFC, 59_000)).toBe("287082");
    expect(totpAt(RFC, 1111111109_000)).toBe("081804");
    expect(totpAt(RFC, 1234567890_000)).toBe("005924");
    expect(totpAt(RFC, 20000000000_000)).toBe("353130");
  });

  it("accepts a code from a step either side, not further", () => {
    const s = newTotpSecret();
    const now = 1_800_000_000_000;
    expect(checkTotp(s, totpAt(s, now), now)).not.toBeNull();
    expect(checkTotp(s, totpAt(s, now - 30_000), now)).not.toBeNull();
    expect(checkTotp(s, totpAt(s, now + 30_000), now)).not.toBeNull();
    expect(checkTotp(s, totpAt(s, now - 95_000), now)).toBeNull();
    expect(checkTotp(s, "12345", now)).toBeNull();
    expect(checkTotp(s, "abcdef", now)).toBeNull();
  });

  it("round-trips base32 and builds the app link", () => {
    const s = newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
    expect(otpauthUrl(s, "me@x.com")).toContain(`secret=${s}`);
  });

  it("makes single-use recovery codes, keeping only hashes", () => {
    const { codes, hashes } = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes.every(isRecoveryShape)).toBe(true);
    expect(hashRecovery(codes[0]!.toUpperCase())).toBe(hashes[0]);
    expect(isRecoveryShape("123456")).toBe(false);
  });
});
