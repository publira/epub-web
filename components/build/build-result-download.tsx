import { useClientMessages } from "#components/i18n/client-messages";
import type { BuildDraftOutput } from "#lib/editor-draft-values";
import { storageAssetURL } from "#lib/mutations";
import type { UploadQueue } from "#lib/uploads";
import { triggerURLDownload } from "#lib/utils";

import { useDraftState } from "../editor/editor-state";
import { useUploadProgress } from "../editor/upload-status";
import { Button } from "../ui/button";

export const useBuildResult = () => {
  const [output, setOutput] = useDraftState<BuildDraftOutput | null>(
    "build.result",
    null
  );
  return {
    clearOutput: () => setOutput(null),
    output,
    recordOutput: ({ asset, filename, project }: Partial<BuildDraftOutput>) => {
      if (asset && filename && project) {
        setOutput({ asset, filename, project });
      }
    },
  };
};

export const BuildResultDownload = ({
  queue,
}: {
  queue: UploadQueue | null;
}) => {
  const t = useClientMessages("draft");
  const { output } = useBuildResult();
  const { canDiscard } = useUploadProgress(queue);
  if (!output || !canDiscard || !queue?.containsProject(output.project)) {
    return null;
  }
  return (
    <Button
      onClick={() =>
        triggerURLDownload(
          storageAssetURL(output.project, output.asset, "output"),
          output.filename
        )
      }
      variant="outline"
    >
      {t("downloadBuild")}
    </Button>
  );
};
