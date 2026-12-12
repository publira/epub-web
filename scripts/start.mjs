// The image's entry point, beside the standalone `server.js`, which binds the
// address in HOSTNAME. Docker sets HOSTNAME to the container ID, so take the
// address from HOST instead.
process.env.HOSTNAME = process.env.HOST || "0.0.0.0";
process.env.PORT ||= "8080";

await import("./server.js");
