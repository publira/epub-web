import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { BuildForm, BuildFormSkeleton } from "#components/build/build-form";
import { ConfigProvider } from "#components/config-provider";
import { getAppConfig } from "#lib/config";
import { getEditorMetadata } from "#lib/locale";

export const generateMetadata = ({
  searchParams,
}: PageProps<"/[locale]">): Promise<Metadata> =>
  getEditorMetadata(searchParams);

// The limits come from the environment of the running server, so they stream
// in after the prerendered shell.
const BuildPage = () => (
  <Suspense fallback={<BuildFormSkeleton />}>
    <ConfigProvider config={connection().then(() => getAppConfig())}>
      <BuildForm />
    </ConfigProvider>
  </Suspense>
);

export default BuildPage;
