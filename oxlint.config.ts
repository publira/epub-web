import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import next from "ultracite/oxlint/next";
import react from "ultracite/oxlint/react";
import vitest from "ultracite/oxlint/vitest";

export default defineConfig({
  extends: [core, react, next, vitest],
  ignorePatterns: [".next/**", "next-env.d.ts"],
  rules: {
    // Intentional sequential image decoding / validation (memory-bound).
    "eslint/no-await-in-loop": "off",
    // The images shown are the visitor's own files and the extracted pages,
    // as Blob URLs, which `next/image` cannot optimize.
    "nextjs/no-img-element": "off",
    // Existing app patterns that need larger refactors (object-URL cache via ref,
    // form.reset binding, drag-state reset, image dimension probing). Tracked
    // separately from the oxc/ultracite toolchain upgrade.
    "react/exhaustive-effect-dependencies": "off",
    "react/memo-dependencies": "off",
    "react/refs": "off",
    "react/set-state-in-effect": "off",
  },
});
