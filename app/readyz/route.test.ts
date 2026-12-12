import { afterEach, describe, expect, it, vi } from "vitest";

import { markShuttingDown } from "#lib/health";

import { GET } from "./route";

// Outside a request, connection() has nothing to wait for.
vi.mock(import("next/server"), () => ({ connection: async () => {} }));

describe("GET /readyz", () => {
  afterEach(() => {
    delete (globalThis as { __epubWebShuttingDown?: boolean })
      .__epubWebShuttingDown;
  });

  it("answers 200 while the server takes requests", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
  });

  it("answers 503 once the server is shutting down", async () => {
    markShuttingDown();

    const response = await GET();

    expect(response.status).toBe(503);
  });
});
