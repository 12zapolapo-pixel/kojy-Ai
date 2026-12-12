/**
 * Vitest config for tests that drive the whole running stack: API, runner and
 * the scripted fake AI (scripts/fake-llm.mjs). They skip unless KOJY_E2E=1
 * and the API answers. CI starts everything in the "e2e" job.
 *   pnpm test:e2e:stack
 */
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@kojyai/shared": path.resolve("packages/shared/src"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["tests/e2e/**/*.test.ts"],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 240_000,
    hookTimeout: 60_000,
  },
});
