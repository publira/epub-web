import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    // `**/build` also matches frontend/src/components/build, a source directory.
    ...(ultracite.ignorePatterns ?? []).filter(
      (pattern) => pattern !== "**/build"
    ),
    ".agents/skills/**",
    ".next/**",
    "next-env.d.ts",
    "pnpm-lock.yaml",
  ],
  sortTailwindcss: {
    functions: ["cva"],
    stylesheet: "./app/globals.css",
  },
});
