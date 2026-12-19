import { vi } from "vitest";

// oxlint-disable-next-line unicorn/prefer-export-from -- Vitest applies the mock before this import, but not before a re-export.
import { loadMessages } from "./catalogs";

// Next.js resolves the server-only marker on the server. Unit tests load the
// same catalogs outside the Next.js module graph.
vi.mock("server-only", () => ({}));

export { loadMessages };
