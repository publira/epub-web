import "server-only";
import type { Locale, Messages } from "./index";

const catalogs = {
  en: () => import("./en.json"),
  ja: () => import("./ja.json"),
} satisfies Record<Locale, () => Promise<{ default: Messages }>>;

export const loadMessages = async (locale: Locale): Promise<Messages> => {
  const { default: messages } = await catalogs[locale]();

  return messages;
};
