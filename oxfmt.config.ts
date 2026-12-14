import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    // `**/build` also matches components/build, a source directory.
    ...(ultracite.ignorePatterns ?? []).filter(
      (pattern) => pattern !== "**/build"
    ),
    ".agents/skills/**",
    ".next/**",
    // Release Please writes the changelog in its own format.
    "CHANGELOG.md",
    "next-env.d.ts",
    "pnpm-lock.yaml",
  ],
  sortTailwindcss: {
    functions: ["cva"],
    stylesheet: "./app/globals.css",
  },
});
