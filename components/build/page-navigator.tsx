import { useId, useState } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { Button } from "#components/ui/button";
import { SelectInput } from "#components/ui/select-input";

import { formatOutputPages } from "./use-build-page-plan";
import type { BuildPagePlan } from "./use-build-page-plan";

/** Leads to any page of the list, which can be far longer than the screen. */
export const PageNavigator = ({
  plan: { imageNumbers, previews, rangesById },
  onShowPage,
}: {
  plan: BuildPagePlan;
  onShowPage: (id: string) => void;
}) => {
  const t = useClientMessages();
  const id = useId();
  const [selectedId, setSelectedId] = useState("");
  // The chosen page may have been removed since.
  const target =
    previews.find((preview) => preview.id === selectedId) ?? previews[0];

  return (
    <div className="flex min-w-0 flex-1 basis-64 items-center gap-2 sm:max-w-sm">
      <label className="sr-only" htmlFor={id}>
        {t("build.pageEdits.navigatorPage")}
      </label>
      <SelectInput
        className="h-8 min-w-0 flex-1 py-1"
        id={id}
        onValueChange={setSelectedId}
        value={target?.id}
      >
        {previews.map((preview, index) => {
          const range = rangesById.get(preview.id);
          return (
            <option key={preview.id} value={preview.id}>
              {[
                preview.file
                  ? t("build.chapters.image", {
                      index: imageNumbers[index],
                      name: preview.name,
                    })
                  : preview.name,
                range && formatOutputPages(t, range),
              ]
                .filter(Boolean)
                .join(" · ")}
            </option>
          );
        })}
      </SelectInput>
      <Button
        className="shrink-0"
        onClick={() => target && onShowPage(target.id)}
        size="sm"
        variant="outline"
      >
        {t("build.pageEdits.navigate")}
      </Button>
    </div>
  );
};
