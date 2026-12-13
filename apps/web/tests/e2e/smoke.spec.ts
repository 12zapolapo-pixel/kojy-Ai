/**
 * Browser smoke tests.
 * OWNERSHIP: apps/web/tests/e2e
 *
 * Run with: pnpm --filter @kojyai/web test:e2e
 *
 * The first group needs the web app and the API. "A new user builds and runs
 * a bot" needs the whole stack with the scripted fake AI (scripts/fake-llm.mjs)
 * and a database to read the sign-up code from: it runs only with KOJY_E2E=1
 * and DATABASE_URL set, as in CI's e2e job.
 */

import { test, expect, type Page } from "@playwright/test";
import pg from "pg";
import { ApiClient, removeAccount, resetAuthLimits } from "../../../../tests/helpers/liveStack";

const passwordBox = (page: Page) => page.getByRole("textbox", { name: "Password" });
const submit = (page: Page) => page.locator("form button[type=submit]");

// ─── Without an account ───────────────────────────────────────────────────────

test("the home page loads", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/KojyAI/);
  await expect(page.getByRole("heading").first()).toBeVisible();
  expect(await page.getAttribute("html", "lang")).toMatch(/^[a-z]{2}/);
});

test("signed-out visitors are sent to sign in", async ({ page }) => {
  for (const path of ["/studio", "/bots", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login/);
  }
});

test("a wrong password says so", async ({ page }) => {
  await resetAuthLimits();
  await page.goto("/login");
  await page.getByLabel("Email").fill("nobody@kojyai-e2e.com");
  await passwordBox(page).fill("wrong-password-1");
  await submit(page).click();
  await expect(page.getByRole("alert")).toContainText(/invalid email or password|too many wrong passwords/i);
});

test("every field on the sign-in and sign-up forms has a label", async ({ page }) => {
  await page.goto("/login");
  for (const form of ["Sign in", "Create account"]) {
    await page.getByRole("group", { name: /sign in or create an account/i }).getByRole("button", { name: form }).click();
    const inputs = page.locator("form input:visible");
    const count = await inputs.count();
    expect(count).toBeGreaterThan(1);
    for (let i = 0; i < count; i++) {
      const input = inputs.nth(i);
      const type = await input.getAttribute("type");
      if (type === "checkbox") continue;
      const id = await input.getAttribute("id");
      const labelled = (await input.getAttribute("aria-label")) || (await input.getAttribute("aria-labelledby"))
        || (id && (await page.locator(`label[for="${id}"]`).count()) > 0);
      expect(labelled, `${form}: input ${i} (${type}) has no label`).toBeTruthy();
    }
  }
});

// ─── The whole path, with the scripted fake AI ────────────────────────────────

test.describe("a new server and a new user", () => {
  test.skip(!process.env.KOJY_E2E || !process.env.DATABASE_URL, "needs the whole stack: KOJY_E2E=1, DATABASE_URL and scripts/fake-llm.mjs");
  test.describe.configure({ mode: "serial" });
  test.setTimeout(240_000);

  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const ownerEmail = `smoke-owner-${stamp}@kojyai-test.com`;
  const email = `smoke-${stamp}@kojyai-test.com`;
  const password = "Smoke-test-pass-42";
  const output = `hello from the smoke test ${stamp}`;
  let db: pg.Client;

  async function signUp(page: Page, address: string, username: string) {
    await page.goto("/login");
    await page.getByRole("group", { name: /sign in or create an account/i }).getByRole("button", { name: "Create account" }).click();
    await page.getByLabel("Email").fill(address);
    await page.getByLabel("Username").fill(username);
    await passwordBox(page).fill(password);
    await submit(page).click();
  }


  test.beforeAll(async () => {
    db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await resetAuthLimits();
  });

  test.afterAll(async () => {
    for (const address of [email, ownerEmail]) {
      const api = new ApiClient();
      const login = await api.call<{ sessionId: string }>("auth.login", { email: address, password });
      if (!login.error) {
        api.token = login.data.sessionId;
        const bots = await api.query<{ id: string }[]>("projects.list");
        for (const b of bots.data ?? []) await api.call("projects.delete", { id: b.id });
      }
      await removeAccount(db, address);
    }
    await db.end();
  });

  test("the first account on a new server is its owner, with no email code", async ({ page }) => {
    const users = await db.query<{ n: number }>("select count(*)::int as n from users");
    test.skip(users.rows[0]!.n > 0, "this server already has accounts (CI runs this on an empty one)");
    await signUp(page, ownerEmail, `owner${stamp.slice(-8)}`);
    // Step 38: signed in straight away, no second sign-in.
    await page.waitForURL(/\/studio/);
    const role = await db.query<{ role: string; status: string }>("select role, status from users where email = $1", [ownerEmail]);
    expect(role.rows[0]).toEqual({ role: "superadmin", status: "active" });
  });

  test("a new user: sign up, confirm the email, sign in, build with Kojy, run, stop", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // Step 38: an idea typed on the home page is kept through sign-up.
    await page.goto("/");
    await page.getByLabel("Describe your bot").fill("A bot that says hello");
    await page.getByRole("button", { name: /Build it/ }).click();
    await expect(page).toHaveURL(/\/login/);

    // Sign up and confirm with the emailed code (read from the database: no email in tests)
    await signUp(page, email, `smoke${stamp.slice(-8)}`);
    await expect(page.getByText("Check your email")).toBeVisible();
    const code = await db.query<{ code: string }>(
      "select o.code from otp_codes o join users u on u.id = o.user_id where u.email = $1 order by o.created_at desc limit 1", [email]);
    await page.getByLabel("Code").fill(code.rows[0]!.code);
    await submit(page).click();
    // Confirmed: signed in, and the idea from the home page is waiting on New bot.
    await page.waitForURL(/\/studio\/new/);
    await expect(page.getByLabel("What should it do?")).toHaveValue("A bot that says hello");

    // Describe a bot; the fake AI follows the SCRIPT in the description
    const program = `import time\nprint(${JSON.stringify(output)}, flush=True)\nwhile True:\n    time.sleep(1)\n`;
    const steps = [
      ["write_file", { path: "main.py", content: program }],
      ["set_entrypoint", { entrypoint: "run: python main.py" }],
      "Your bot is ready to run.",
    ];
    await page.goto("/studio/new");
    await page.getByLabel("Name").fill("smoke-bot");
    await page.getByLabel("What should it do?").fill(`SCRIPT ${JSON.stringify(steps)}`);
    await page.getByRole("button", { name: /Build it with Kojy/ }).click();
    await page.waitForURL(/\/studio\/p\//);
    // The first visit's tour: three steps, then gone for good.
    const tour = page.getByRole("dialog", { name: "Getting started" });
    await expect(tour).toContainText("Chat with Kojy");
    await tour.getByRole("button", { name: "Next" }).click();
    await tour.getByRole("button", { name: "Next" }).click();
    await tour.getByRole("button", { name: "Got it" }).click();
    await expect(tour).toBeHidden();

    // Kojy's work shows in the chat
    await expect(page.getByText(/Created main\.py/)).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText(/Set the entrypoint to run: python main\.py/)).toBeVisible();
    await expect(page.getByText("Your bot is ready to run.").last()).toBeVisible();

    // A file sent with a message: it waits under the box, then shows in the owner's message
    await page.locator('input[type="file"]').setInputFiles({ name: "crash.log", mimeType: "text/plain", buffer: Buffer.from("Traceback: KeyError 'coins'") });
    await expect(page.getByRole("list", { name: "Files to send" })).toContainText("crash.log");
    await page.getByLabel("Message to Kojy").fill(`SCRIPT ${JSON.stringify(["Read the log."])}`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("📄 crash.log")).toBeVisible();
    await expect(page.getByText("Read the log.").last()).toBeVisible({ timeout: 60_000 });

    // Run: the bot's own output reaches the console
    await page.getByRole("button", { name: /^Run$/ }).click();
    const consoleOutput = page.getByRole("region", { name: "Console output" });
    await expect(consoleOutput.getByText(output)).toBeVisible({ timeout: 150_000 });
    await expect(page.getByText("Running").first()).toBeVisible();

    // Stop
    await page.getByRole("button", { name: /^Stop$/ }).click();
    await expect(page.getByRole("button", { name: /^Run$/ })).toBeVisible({ timeout: 60_000 });

    // The report card: Test all checks a copy of the bot and fills the Checks tab.
    await page.getByRole("button", { name: /^checks$/i }).click();
    await page.getByRole("button", { name: "Test all" }).click();
    // (the chat shows the card made after Kojy's build too; the Checks tab's is the last one)
    const card = page.getByRole("region", { name: "Report card" }).last();
    await expect(card).toBeVisible({ timeout: 120_000 });
    await expect(card).toContainText("Commands");
    await expect(page.getByRole("button", { name: "Test all" })).toBeEnabled({ timeout: 120_000 });

    expect(errors).toEqual([]);
  });
});
