import type { Metadata } from "next";

import { App } from "#components/app";
import { getAppConfig, getPublicURL } from "#lib/config";
import { getRequestLocale } from "#lib/locale";
import { getPageMetadata } from "#lib/metadata";
import { parseMode } from "#lib/mode";

export const generateMetadata = async (): Promise<Metadata> => {
  const { explicit, locale } = await getRequestLocale();

  return getPageMetadata({
    explicit,
    locale,
    path: "/",
    publicURL: getPublicURL(),
  });
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// The page reads the request's headers, so it renders on each request and
// the limits follow the environment of the running server.
const Page = async ({ searchParams }: PageProps) => {
  const { mode } = await searchParams;

  return <App config={getAppConfig()} initialMode={parseMode(mode)} />;
};

export default Page;
