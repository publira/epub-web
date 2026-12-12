import type en from "./en.json";

/** The English catalog defines the keys every catalog provides. */
export type Messages = typeof en;

// Typing each catalog as English's shape fails the typecheck when a
// translation is missing a key.
const catalogs = {
  en: () => import("./en.json"),
  ja: () => import("./ja.json"),
} satisfies Record<string, () => Promise<{ default: Messages }>>;

/** A language with a catalog in this directory, such as `en`. */
export type Locale = keyof typeof catalogs;

/** Every language with a catalog. */
export const locales = Object.keys(catalogs) as Locale[];

/** The catalog of `locale`, loaded on demand so a page carries its own only. */
export const loadMessages = async (locale: Locale): Promise<Messages> => {
  const { default: messages } = await catalogs[locale]();

  return messages;
};
