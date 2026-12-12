import { isReady } from "#lib/health";

/** Answers 200 while the server takes requests, and 503 once it is shutting down. */
export const GET = () => new Response(null, { status: isReady() ? 200 : 503 });
