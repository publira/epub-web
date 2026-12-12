import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { ConfigProvider } from "#components/config-provider";
import {
  ExtractForm,
  ExtractFormSkeleton,
} from "#components/extract/extract-form";
import { getAppConfig } from "#lib/config";
import { getEditorMetadata } from "#lib/locale";

export const generateMetadata = ({
  searchParams,
}: PageProps<"/[locale]/extract">): Promise<Metadata> =>
  getEditorMetadata(searchParams);

// The limits come from the environment of the running server, so they stream
// in after the prerendered shell.
const ExtractPage = () => (
  <Suspense fallback={<ExtractFormSkeleton />}>
    <ConfigProvider config={connection().then(() => getAppConfig())}>
      <ExtractForm />
    </ConfigProvider>
  </Suspense>
);

export default ExtractPage;
