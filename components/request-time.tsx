import { connection } from "next/server";
import { Suspense } from "react";

const Connection = async () => {
  await connection();
  return null;
};

/**
 * Tells Next.js the page reads request-time data on purpose, which lets its
 * metadata read searchParams. It renders nothing.
 */
export const RequestTime = () => (
  <Suspense fallback={null}>
    <Connection />
  </Suspense>
);
