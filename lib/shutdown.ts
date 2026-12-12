import { getShutdownTimeoutMs } from "./config";
import { markShuttingDown } from "./health";

/**
 * Makes `/readyz` answer 503 and bounds by EPUB_WEB_SHUTDOWN_TIMEOUT the
 * graceful shutdown Next.js runs on the same signal.
 */
export const onShutdownSignal = (signal: NodeJS.Signals) => {
  markShuttingDown();
  console.info(`${signal} received; shutting down`);

  const timeoutMs = getShutdownTimeoutMs();
  if (timeoutMs > 0) {
    setTimeout(() => {
      console.error(`graceful shutdown did not finish within ${timeoutMs} ms`);
      process.exit(1);
    }, timeoutMs).unref();
  }
};

/** Runs `onShutdownSignal` beside the graceful shutdown of Next.js. */
export const handleShutdownSignals = () => {
  process.once("SIGTERM", onShutdownSignal);
  process.once("SIGINT", onShutdownSignal);
};
