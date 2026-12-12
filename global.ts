import type { Locale, Messages } from "#locales";

// Types the locale and the message keys of next-intl's APIs, so an unknown
// key fails the typecheck.
declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
