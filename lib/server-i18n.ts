import { createServerMessages } from "@publira/intl/server";

import type { Locale } from "#locales";
import { loadMessages } from "#locales/catalogs";

import { getPageLocale } from "./locale";

export const { getMessages } = createServerMessages(
  async (locale: Locale) => ({ catalog: await loadMessages(locale), locale }),
  getPageLocale
);
