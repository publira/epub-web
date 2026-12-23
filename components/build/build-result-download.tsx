import { useClientMessages } from "#components/i18n/client-messages";
import { buildOutputFormatNames } from "#lib/build-settings";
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

/** The last generated file, while its project is there to download it from. */
export const useDownloadableResult = (queue: UploadQueue | null) => {
  const { output } = useBuildResult();
  const { canDiscard } = useUploadProgress(queue);
  return output && canDiscard && queue?.containsProject(output.project)
    ? output
    : null;
};

export const BuildResultDownload = ({
  output,
}: {
  output: BuildDraftOutput;
}) => {
  const t = useClientMessages("draft");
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
      {t("downloadBuild", {
        format:
          buildOutputFormatNames[
            output.filename.endsWith(".cbz") ? "cbz" : "epub"
          ],
      })}
    </Button>
  );
};
