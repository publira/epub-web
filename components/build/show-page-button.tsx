import { useClientMessages } from "#components/i18n/client-messages";
import { Button } from "#components/ui/button";

/** Leads from a cover or chapter control to its image in the page list. */
export const ShowPageButton = ({
  label,
  page,
  onClick,
}: {
  /** Names the image, starting with the visible text. */
  label: string;
  /** The EPUB page the image starts at, once it is known. */
  page?: number;
  onClick: () => void;
}) => {
  const t = useClientMessages("build.pageEdits");
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <Button aria-label={label} onClick={onClick} size="sm" variant="outline">
        {t("showInList")}
      </Button>
      {page !== undefined && t("epubPage", { page })}
    </div>
  );
};
