import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    projects: [
      {
        extends: true,
        test: {
          exclude: ["e2e/**", "integration/**", "node_modules/**"],
          include: ["**/*.test.{ts,tsx}"],
          name: "unit",
        },
      },
      {
        extends: true,
        test: {
          // Each file starts the production build, which takes a while.
          hookTimeout: 120_000,
          include: ["integration/**/*.test.ts"],
          name: "integration",
          testTimeout: 60_000,
        },
      },
    ],
  },
});
