import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Reads `i18n/request.ts`.
const withNextIntl = createNextIntlPlugin();

// Sent with every response, the Go Route Handlers' included.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  experimental: {
    // Route handlers under `app/api` and the Go Proxy in `proxy.go`.
    goRoutes: true,
    turbopackRustReactCompiler: true,
  },
  headers: () => [{ headers: securityHeaders, source: "/:path*" }],
  // The page shows the visitor's own files as Blob URLs, so nothing goes
  // through the image optimizer.
  images: { unoptimized: true },
  // One directory to copy into the image; the Go executables come with it.
  output: "standalone",
  partialPrefetching: true,
  // Without the optimizer, sharp, which it would load, and its libvips
  // binaries stay out of the standalone output.
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**", "node_modules/@img/**"],
  },
  poweredByHeader: false,
  reactCompiler: true,
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"] },
    },
  },
};

export default withNextIntl(nextConfig);
