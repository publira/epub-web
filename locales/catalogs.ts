import "server-only";
import type { Locale, Messages } from "./index";

const catalogs: Partial<Record<string, () => Promise<Messages>>> =
  import.meta.glob<Messages>("./*.json", { import: "default" });

export const loadMessages = (locale: Locale): Promise<Messages> => {
  const load = catalogs[`./${locale}.json`];
  if (!load) {
    return Promise.reject(
      new Error(`Missing message catalog for locale "${locale}"`)
    );
  }

  return load();
};
