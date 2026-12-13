import { describe, expect, it } from "vitest";
import { passwordProblem, PASSWORD_MIN } from "../../apps/api/src/modules/auth/passwordPolicy.js";
import { allowedOrigins } from "../../apps/api/src/utils/origins.js";

describe("new-password policy (security S1)", () => {
  it("needs at least 12 characters", () => {
    expect(PASSWORD_MIN).toBe(12);
    expect(passwordProblem("Tr0ub4dor&3")).toMatch(/12 characters/);
    expect(passwordProblem("correct horse battery")).toBeNull();
  });

  it("refuses common passwords, even with digits and symbols tacked on", () => {
    for (const p of ["password1234", "Password1234!", "qwertyuiop12", "iloveyou2024!!", "passwordpassword", "qwertyqwerty12", "minecraft12345"]) {
      expect(passwordProblem(p), p).not.toBeNull();
    }
  });

  it("refuses repeats and simple runs", () => {
    for (const p of ["aaaaaaaaaaaaaa", "123456789012", "abcdefghijklm", "zyxwvutsrqponm", "0987654321098"]) {
      expect(passwordProblem(p), p).not.toBeNull();
    }
  });

  it("refuses the account's own email name or username", () => {
    expect(passwordProblem("samwise-gardens-77", { email: "samwise@example.com" })).toMatch(/email/);
    expect(passwordProblem("my-name-is-botmaker!", { username: "botmaker" })).toMatch(/username/);
    expect(passwordProblem("blue-kettle-orbit-9", { email: "samwise@example.com", username: "botmaker" })).toBeNull();
  });

  it("accepts long, uncommon passwords", () => {
    for (const p of ["SecureTestPass!99", "Smoke-test-pass-42", "violet tram singing loudly"]) expect(passwordProblem(p), p).toBeNull();
  });
});

describe("allowed origins (security S1)", () => {
  it("is FRONTEND_URL plus CORS_ORIGINS, never a wildcard", () => {
    expect(allowedOrigins({ FRONTEND_URL: "https://kojy.example/", CORS_ORIGINS: "https://staging.kojy.example, *", WS_EXTRA_ALLOWED_ORIGINS: "https://old.example" }))
      .toEqual(["https://kojy.example", "https://staging.kojy.example", "https://old.example"]);
    expect(allowedOrigins({})).toEqual(["http://localhost:5173"]);
  });
});
