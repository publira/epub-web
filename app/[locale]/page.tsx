import type { Metadata } from "next";
import { connection } from "next/server";

import { App } from "#components/app";
import { getAppConfig, getPublicURL } from "#lib/config";
import { matchLocale } from "#lib/i18n";
import { getPageLocale } from "#lib/locale";
import { getPageMetadata } from "#lib/metadata";
import { parseMode } from "#lib/mode";

export const generateMetadata = async ({
  searchParams,
}: PageProps<"/[locale]">): Promise<Metadata> => {
  const [locale, { lang }] = await Promise.all([getPageLocale(), searchParams]);

  return getPageMetadata({
    explicit: typeof lang === "string" && matchLocale(lang) === locale,
    locale,
    path: "/",
    publicURL: getPublicURL(),
  });
};

// The limits come from the environment of the running server and the mode
// from the request, so both stream in after the prerendered shell.
const Page = ({ searchParams }: PageProps<"/[locale]">) => (
  <App
    config={connection().then(() => getAppConfig())}
    mode={searchParams.then(({ mode }) => parseMode(mode))}
  />
);

export default Page;
