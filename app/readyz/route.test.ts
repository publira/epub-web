import { afterEach, describe, expect, it } from "vitest";

import { markShuttingDown } from "#lib/health";

import { GET } from "./route";

describe("GET /readyz", () => {
  afterEach(() => {
    delete (globalThis as { __epubWebShuttingDown?: boolean })
      .__epubWebShuttingDown;
  });

  it("answers 200 while the server takes requests", () => {
    expect(GET().status).toBe(200);
  });

  it("answers 503 once the server is shutting down", () => {
    markShuttingDown();

    expect(GET().status).toBe(503);
  });
});
