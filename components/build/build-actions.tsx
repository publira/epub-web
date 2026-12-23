import { useClientMessages } from "#components/i18n/client-messages";
import { isSameBuild } from "#lib/build-draft";
import type { BuildValues } from "#lib/build-draft";
import type { LocalizedText } from "#lib/i18n";
import type { UploadQueue } from "#lib/uploads";

import { ConversionSubmit } from "../editor/conversion-controls";
import { ConversionFeedback } from "../editor/conversion-feedback";
import { useDraftState } from "../editor/editor-state";
import { BuildProfileFindings } from "./build-profile-controls";
import type { BuildProfileResult } from "./build-profile-controls";
import {
  BuildResultDownload,
  useDownloadableResult,
} from "./build-result-download";
import { useBuildFileImport } from "./use-build-file-import";
import type { BuildPagePlan } from "./use-build-page-plan";

interface BuildFailure {
  message: LocalizedText;
  values: BuildValues;
}

/** The drafts that the feedback on display is about. */
export const useBuildAttempts = () => {
  const [generated, setGenerated] = useDraftState<BuildValues | null>(
    "build.generated",
    null
  );
  const [failure, setFailure] = useDraftState<BuildFailure | null>(
    "build.failure",
    null
  );
  return { failure, generated, setFailure, setGenerated };
};

/** What goes into the output, and the pages that come out once they are known. */
const formatPlanCounts = (
  t: ReturnType<typeof useClientMessages<"build">>,
  { blankCount, format, imageCount, pageCount, splitCount }: BuildPagePlan
) =>
  [
    imageCount === 0
      ? t("summary.empty")
      : t("summary.images", { count: imageCount }),
    blankCount > 0 && t("summary.blanks", { count: blankCount }),
    // Without every image read, neither number would be the final one.
    imageCount > 0 &&
      pageCount && [
        splitCount > 0 && t("summary.splits", { count: splitCount }),
        t("summary.pages", { count: pageCount, format }),
      ],
  ]
    .flat()
    .filter(Boolean)
    .join(" · ");

interface BuildActionsProps {
  disabled: boolean;
  error: LocalizedText | null;
  pending: boolean;
  plan: BuildPagePlan;
  profileResult: BuildProfileResult | null;
  queue: UploadQueue | null;
  success: LocalizedText | null;
  values: BuildValues;
  viewportInvalid: boolean;
}

/** What the draft makes, the button that makes it, and what the last one made. */
export const BuildActions = ({
  disabled,
  error,
  pending,
  plan,
  profileResult,
  queue,
  success,
  values,
  viewportInvalid,
}: BuildActionsProps) => {
  const t = useClientMessages("build");
  const { failure, generated } = useBuildAttempts();
  const { isImporting } = useBuildFileImport();
  const output = useDownloadableResult(queue);
  const stale = {
    error:
      !!error &&
      failure?.message === error &&
      !isSameBuild(failure.values, values),
    // A restored draft does not tell which version of it made the file.
    success:
      !pending &&
      !!(success || output || profileResult) &&
      !(generated && isSameBuild(generated, values)),
  };

  return (
    <div className="grid gap-2 sm:max-lg:grid-cols-[minmax(0,1fr)_auto] sm:max-lg:items-center [&>*]:min-w-0 sm:max-lg:[&>*]:col-span-full">
      <div className="text-sm sm:max-lg:col-span-1!">
        <p className="m-0 truncate font-medium" dir="auto">
          {values.title.trim() || t("untitled")}
        </p>
        <p className="m-0 text-muted-foreground">{formatPlanCounts(t, plan)}</p>
      </div>
      <div className="grid sm:max-lg:col-span-1!">
        <ConversionSubmit disabled={disabled || isImporting} pending={pending}>
          {pending ? t("submitting") : t("submit", { format: plan.format })}
        </ConversionSubmit>
      </div>
      <p className="m-0 text-sm text-destructive" hidden={!viewportInvalid}>
        {t("viewport.invalidDimensions")}
      </p>
      <ConversionFeedback error={error} stale={stale} success={success} />
      {stale.error && (
        <p className="m-0 text-sm text-muted-foreground">
          {t("summary.staleError")}
        </p>
      )}
      {stale.success && (
        <p className="m-0 text-sm text-muted-foreground">
          {t("summary.staleOutput")}
        </p>
      )}
      {output && <BuildResultDownload output={output} />}
      {profileResult && (
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The keyboard scrolls a long report.
        <div tabIndex={0}>
          <BuildProfileFindings result={profileResult} />
        </div>
      )}
    </div>
  );
};
