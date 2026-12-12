import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const standaloneDir = fileURLToPath(
  new URL("../.next/standalone/", import.meta.url)
);

export interface RunningServer {
  /** Resolves with the exit code once the process has exited. */
  exited: Promise<number | null>;
  /** Everything the server wrote to stdout and stderr so far. */
  logs: () => string;
  process: ChildProcess;
  /** Sends SIGTERM and waits for the process to exit. */
  stop: () => Promise<number | null>;
  url: string;
}

const getFreePort = async (): Promise<number> => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
};

const waitUntilLive = async (url: string, server: ChildProcess) => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`server exited with ${server.exitCode}`);
    }
    try {
      const response = await fetch(`${url}/livez`);
      if (response.ok) {
        return;
      }
    } catch {
      // Not listening yet.
    }
    await delay(100);
  }
  throw new Error("server did not become live");
};

/**
 * Starts the production build, `.next/standalone/server.js` with its Go
 * executable, as the container runs it, with `env` added to the environment.
 */
export const startServer = async (
  env: Record<string, string> = {}
): Promise<RunningServer> => {
  if (!existsSync(`${standaloneDir}server.js`)) {
    throw new Error("Run `pnpm build` before the integration tests.");
  }

  const port = await getFreePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: standaloneDir,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      NODE_ENV: "production",
      PORT: String(port),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const exited = once(child, "exit").then(([code]) => code as number | null);

  const url = `http://127.0.0.1:${port}`;
  await waitUntilLive(url, child);

  return {
    exited,
    logs: () => output,
    process: child,
    stop: () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
      }
      return exited;
    },
    url,
  };
};
