import type en from "./en.json";

/** The English catalog defines the keys every catalog provides. */
export type Messages = typeof en;

export const locales = ["en", "ja"] as const;

/** A language with a catalog in this directory, such as `en`. */
export type Locale = (typeof locales)[number];
