import type { Metadata } from "next";

import { ExtractForm } from "#components/extract/extract-form";
import { RequestTime } from "#components/request-time";
import { getEditorMetadata } from "#lib/metadata";

export const generateMetadata = ({
  searchParams,
}: PageProps<"/[locale]/extract">): Promise<Metadata> =>
  getEditorMetadata(searchParams);

// The metadata reads ?lang= for the canonical URL.
const ExtractPage = () => (
  <>
    <ExtractForm />
    <RequestTime />
  </>
);

export default ExtractPage;
