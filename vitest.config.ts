import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "tests/integration/**/*.test.ts"],
    pool: "forks",
    testTimeout: 30_000,
    // A poll waits as long as the integration helpers' waitFor: a session's start, clone and
    // cleanup take longer than Vitest's default second when other tests run at the same time.
    expect: { poll: { timeout: 10_000 } },
  },
});
