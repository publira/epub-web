import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it } from "vitest";

import { sameOrigin } from "./fixtures";
import { startServer } from "./server";
import type { RunningServer } from "./server";

const boundary = "epub-web-integration";

interface SlowUpload {
  finish: () => void;
  request: ClientRequest;
  response: Promise<{ body: string; status: number | undefined }>;
}

/** Starts an upload to /api/extract that stays in flight until `finish`. */
const startSlowUpload = (server: RunningServer): SlowUpload => {
  const url = new URL(`${server.url}/api/extract`);
  const upload = request({
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      ...sameOrigin,
    },
    hostname: url.hostname,
    method: "POST",
    path: url.pathname,
    port: url.port,
  });
  const response = once(upload, "response").then(async ([res]) => {
    const message = res as IncomingMessage;
    return { body: await text(message), status: message.statusCode };
  });
  upload.write(
    `--${boundary}\r\nContent-Disposition: form-data; name="epub"; filename="a.epub"\r\nContent-Type: application/epub+zip\r\n\r\nnot an epub`
  );

  return {
    finish: () => upload.end(`\r\n--${boundary}--\r\n`),
    request: upload,
    response,
  };
};

/** The process IDs of the children of `pid`, such as the Go executable. */
const childPids = (pid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf-8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
};

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Waits up to five seconds for every process to exit.
const runningAfterExit = async (pids: number[]) => {
  const deadline = Date.now() + 5000;
  while (pids.some(isRunning) && Date.now() < deadline) {
    await delay(50);
  }
  return pids.filter(isRunning);
};

describe("the server lifecycle", () => {
  let server: RunningServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  it("answers the health checks", async () => {
    server = await startServer();

    const live = await fetch(`${server.url}/livez`);
    const ready = await fetch(`${server.url}/readyz`);

    expect([live.status, ready.status]).toStrictEqual([200, 200]);
  });

  it("finishes a request in flight on SIGTERM, then stops the Go executable", async () => {
    server = await startServer();
    const upload = startSlowUpload(server);
    await delay(300);
    const goPids = childPids(server.process.pid ?? 0);

    expect(goPids.length).toBeGreaterThan(0);

    server.process.kill("SIGTERM");
    await delay(300);

    // New connections are refused while the upload is still in flight.
    await expect(fetch(`${server.url}/readyz`)).rejects.toThrow("fetch failed");

    upload.finish();
    const response = await upload.response;

    expect({
      body: JSON.parse(response.body) as unknown,
      status: response.status,
    }).toStrictEqual({
      body: expect.objectContaining({ code: "invalid_epub" }),
      status: 400,
    });

    await expect(server.exited).resolves.toBe(143);
    await expect(runningAfterExit(goPids)).resolves.toStrictEqual([]);
  });

  it("exits after EPUB_WEB_SHUTDOWN_TIMEOUT when a request does not finish", async () => {
    server = await startServer({ EPUB_WEB_SHUTDOWN_TIMEOUT: "1s" });
    const upload = startSlowUpload(server);
    upload.response.catch(() => {
      // The server goes away mid-request.
    });
    await delay(300);
    const goPids = childPids(server.process.pid ?? 0);

    const start = Date.now();
    server.process.kill("SIGTERM");

    await expect(server.exited).resolves.toBe(1);
    expect(Date.now() - start).toBeLessThan(5000);
    expect(server.logs()).toContain("graceful shutdown did not finish");

    upload.request.destroy();

    // The Go executable sees its standard input close and exits as well.
    expect(goPids.length).toBeGreaterThan(0);
    await expect(runningAfterExit(goPids)).resolves.toStrictEqual([]);
  });
});
