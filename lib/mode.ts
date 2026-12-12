import { getQueryHref } from "./utils";

/** The page's two panels, named by `?mode=`. */
export const modes = ["build", "extract"] as const;

export type Mode = (typeof modes)[number];

const modeQueryParam = "mode";

/**
 * The mode of the page under app/[locale]/(editor), from its child segment:
 * proxy.go routes `?mode=extract` to `extract` and every other value to the
 * page itself.
 */
export const modeOfSegment = (segment: string | null): Mode =>
  segment === "extract" ? "extract" : "build";

/** A link to the page in `mode`, which leaves `?mode=` out for the default. */
export const getModeHref = (query: URLSearchParams | null, mode: Mode) =>
  getQueryHref(query, modeQueryParam, mode === "build" ? null : mode);
