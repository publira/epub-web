import type { Metadata } from "next";

import { BuildForm } from "#components/build/build-form";
import { RequestTime } from "#components/request-time";
import { getEditorMetadata } from "#lib/metadata";

export const generateMetadata = ({
  searchParams,
}: PageProps<"/[locale]">): Promise<Metadata> =>
  getEditorMetadata(searchParams);

// The metadata reads ?lang= for the canonical URL.
const BuildPage = () => (
  <>
    <BuildForm />
    <RequestTime />
  </>
);

export default BuildPage;
