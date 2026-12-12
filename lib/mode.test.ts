import { describe, expect, it } from "vitest";

import { parseMode } from "./mode";

describe(parseMode, () => {
  it("reads a known mode", () => {
    expect(parseMode("extract")).toBe("extract");
    expect(parseMode("build")).toBe("build");
  });

  it("falls back to build for a missing, unknown, or repeated value", () => {
    expect(parseMode(undefined)).toBe("build");
    expect(parseMode("invalid")).toBe("build");
    expect(parseMode(["extract", "build"])).toBe("build");
  });
});
