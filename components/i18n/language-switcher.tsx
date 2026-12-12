"use client";

import { Languages } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useId, useRef } from "react";
import { useIntl } from "react-intl";

import { interfaceLocales, localeQueryParam, persistLocale } from "#lib/i18n";
import type { Locale } from "#lib/i18n";

import { useLocale, useSetLocale } from "./locale-provider";

// Each entry names its language in that language, so it stays recognisable
// whichever locale is active.
const getEndonym = (locale: Locale): string =>
  new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;

// The link stays on the current path and keeps the other parameters, such as
// the mode.
const getLocaleHref = (
  query: URLSearchParams | null,
  locale: Locale
): string => {
  const params = new URLSearchParams(query ?? undefined);
  params.set(localeQueryParam, locale);
  return `?${params}`;
};

interface LanguageMenuProps {
  /** The request's query, or null in the prerendered shell. */
  query: URLSearchParams | null;
}

const LanguageMenu = ({ query }: LanguageMenuProps) => {
  const intl = useIntl();
  const locale = useLocale();
  const setLocale = useSetLocale();
  const menuId = useId();
  const menuRef = useRef<HTMLUListElement>(null);
  const label = intl.formatMessage({ id: "app.languageSwitcher.label" });

  const handleSelect = (
    event: React.MouseEvent<HTMLAnchorElement>,
    option: Locale
  ) => {
    // The link works on its own; with JavaScript the switch happens in place.
    event.preventDefault();
    persistLocale(option);
    setLocale(option);
    menuRef.current?.hidePopover();
  };

  // With a single catalog there is nothing to switch to.
  const locales = interfaceLocales;
  if (locales.length < 2) {
    return null;
  }

  // The popover gives light dismiss, Escape, and focus return; CSS anchor
  // positioning places it under the button.
  return (
    <>
      <button
        aria-label={label}
        className="grid size-9 cursor-pointer place-items-center rounded-control border border-input bg-card text-foreground transition-colors duration-state ease-state [anchor-name:--language-switcher] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        popoverTarget={menuId}
        title={label}
        type="button"
      >
        <Languages aria-hidden="true" size={18} />
      </button>
      <ul
        aria-label={label}
        className="inset-auto m-0 mt-2 min-w-36 list-none rounded-surface border border-border bg-popover p-1 text-popover-foreground shadow-floating [position-anchor:--language-switcher] [position-area:bottom_span-left] [position-try-fallbacks:flip-block]"
        id={menuId}
        popover="auto"
        ref={menuRef}
      >
        {locales.map((option) => (
          <li key={option}>
            <a
              aria-current={option === locale ? "true" : undefined}
              className="block rounded-control px-3 py-2 text-sm text-foreground no-underline transition-colors duration-state ease-state hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current=true]:font-medium aria-[current=true]:text-primary"
              href={getLocaleHref(query, option)}
              hrefLang={option}
              lang={option}
              onClick={(event) => handleSelect(event, option)}
            >
              {getEndonym(option)}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
};

const LanguageMenuWithQuery = () => <LanguageMenu query={useSearchParams()} />;

/** A menu of links to the page in each interface language. */
export const LanguageSwitcher = () => (
  <Suspense fallback={<LanguageMenu query={null} />}>
    <LanguageMenuWithQuery />
  </Suspense>
);
