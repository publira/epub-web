import { useClientMessages } from "#components/i18n/client-messages";
import { Button } from "#components/ui/button";

import type { BuildOutputPages } from "./use-build-page-plan";

/** Leads from a cover or chapter control to its image in the page list. */
export const ShowPageButton = ({
  label,
  range,
  onClick,
}: {
  /** Names the image, starting with the visible text. */
  label: string;
  /** The output pages of the image, once they are known. */
  range?: BuildOutputPages | null;
  onClick: () => void;
}) => {
  const t = useClientMessages("build.pageEdits");
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <Button aria-label={label} onClick={onClick} size="sm" variant="outline">
        {t("showInList")}
      </Button>
      {range && t("outputPage", { format: range.format, page: range.first })}
    </div>
  );
};
