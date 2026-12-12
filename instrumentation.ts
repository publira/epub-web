export const register = async () => {
  // The shutdown signals reach the Node.js server, which owns the port and
  // starts the Go Route Handlers.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { handleShutdownSignals } = await import("#lib/shutdown");
    handleShutdownSignals();
  }
};
