import { defineConfig } from "vitest/config";

// Live cloud tests: real resources in a real subscription. Run only on request (pnpm test:live).
export default defineConfig({
  test: {
    include: ["tests/live/**/*.test.ts"],
    pool: "forks",
    testTimeout: 60 * 60_000,
    hookTimeout: 30 * 60_000,
    fileParallelism: false,
  },
});
