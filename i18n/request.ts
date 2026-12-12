import { hasLocale, IntlErrorCode } from "next-intl";
import { getRequestConfig } from "next-intl/server";

import { getPageLocale } from "#lib/locale";
import { loadMessages, locales } from "#locales";

// The locale comes from the `[locale]` root param `proxy.go` rewrites to, so
// every language and mode stays prerendered. A locale passed explicitly, as
// `getTranslations({ locale })` does, wins.
export default getRequestConfig(async ({ locale: requested }) => {
  const locale = hasLocale(locales, requested)
    ? requested
    : await getPageLocale();

  return {
    locale,
    messages: await loadMessages(locale),
    // next-intl logs a missing message and shows its key instead. Throwing
    // fails the prerender, so a gap in a catalog fails the build.
    onError: (error) => {
      if (error.code === IntlErrorCode.MISSING_MESSAGE) {
        throw error;
      }

      console.error(error);
    },
  };
});
