import { useClientMessages } from "#components/i18n/client-messages";
import { Button } from "#components/ui/button";
import { SelectInput } from "#components/ui/select-input";
import { TextInput } from "#components/ui/text-input";
import type { BuildAsset } from "#lib/build";
import {
  chapterTitlesFit,
  getChapterEntries,
  getChapterRows,
  maxChapterDepth,
  maxChapters,
  maxChapterTitleBytes,
  removeChapterMarker,
} from "#lib/build-chapters";
import type { ChapterMarker, ChapterRow } from "#lib/build-chapters";

import { ShowPageButton } from "./show-page-button";
import type { BuildOutputPages } from "./use-build-page-plan";

type PageRanges = ReadonlyMap<string, BuildOutputPages | null>;

interface ChapterNode {
  row: ChapterRow;
  children: ChapterNode[];
}

const chapterTree = (rows: readonly ChapterRow[]): ChapterNode[] => {
  const roots: ChapterNode[] = [];
  const levels = [roots];
  for (const row of rows) {
    const children: ChapterNode[] = [];
    levels[row.depth].push({ children, row });
    levels[row.depth + 1] = children;
  }
  return roots;
};

const ChapterPreview = ({
  assets,
  nodes,
  ranges,
}: {
  assets: readonly BuildAsset[];
  nodes: ChapterNode[];
  ranges: PageRanges;
}) => {
  const t = useClientMessages("build");
  return (
    <ol className="my-1 list-decimal space-y-1 ps-6">
      {nodes.map(({ children, row: { assetId, id, imageIndex, title } }) => {
        const range = assetId ? ranges.get(assetId) : null;
        return (
          <li key={id} className="wrap-anywhere">
            <bdi>{title.trim()}</bdi>
            {imageIndex !== undefined && (
              <span className="ms-2 text-xs text-muted-foreground">
                {t("chapters.image", {
                  index: imageIndex + 1,
                  name: assets[imageIndex].file.name,
                })}
                {range &&
                  ` · ${t("pageEdits.outputPage", {
                    format: range.format,
                    page: range.first,
                  })}`}
              </span>
            )}
            {children.length > 0 && (
              <ChapterPreview
                assets={assets}
                nodes={children}
                ranges={ranges}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
};

interface BuildChapterControlsProps {
  assets: readonly BuildAsset[];
  disabled: boolean;
  markers: readonly ChapterMarker[];
  /** The output pages of each image, by its ID. */
  ranges: PageRanges;
  onChange: (markers: ChapterMarker[]) => void;
  onShowPage: (id: string) => void;
}

export const BuildChapterControls = ({
  assets,
  disabled,
  markers,
  ranges,
  onChange,
  onShowPage,
}: BuildChapterControlsProps) => {
  const t = useClientMessages("build.chapters");
  if (assets.length === 0) {
    return null;
  }
  const rows = getChapterRows(markers, assets, true);
  const preview = getChapterRows(markers, assets);
  const change = (id: string, update: Partial<ChapterMarker>) =>
    onChange(
      markers.map((marker) =>
        marker.id === id ? { ...marker, ...update } : marker
      )
    );
  const changeParent = (id: string, parentId?: string) => {
    // Use the displayed hierarchy after any page reordering.
    onChange(
      rows.map(({ assetId, id: rowId, parentId: previousParent, title }) => ({
        assetId,
        id: rowId,
        parentId: rowId === id ? parentId : previousParent,
        title,
      }))
    );
  };

  return (
    <details className="rounded-control border border-border p-3">
      <summary className="cursor-pointer font-medium">{t("label")}</summary>
      <p className="my-2 text-sm text-muted-foreground">{t("help")}</p>
      <fieldset className="grid gap-2" disabled={disabled}>
        {rows.map((row, index) => {
          const previousSibling = rows
            .slice(0, index)
            .findLast(({ depth }) => depth <= row.depth);
          const parent = rows.find(({ id }) => id === row.parentId);
          const endOfSection = rows.findIndex(
            ({ depth }, position) => position > index && depth <= row.depth
          );
          const deepest = rows
            .slice(index, endOfSection === -1 ? rows.length : endOfSection)
            .some(({ depth }) => depth >= maxChapterDepth);
          const entry = index + 1;
          const { assetId: target } = row;
          return (
            <div
              key={row.id}
              className="grid min-w-0 gap-2 rounded-control border border-border p-2 sm:ms-(--chapter-indent)"
              style={
                {
                  "--chapter-indent": `${row.depth * 0.75}rem`,
                } as React.CSSProperties
              }
            >
              <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                <label className="grid min-w-0 gap-1 text-sm">
                  {t("title", { entry })}
                  <TextInput
                    dir="auto"
                    maxLength={maxChapterTitleBytes}
                    value={row.title}
                    onValueChange={(title) => change(row.id, { title })}
                  />
                </label>
                {row.assetId && (
                  <label className="grid min-w-0 gap-1 text-sm">
                    {t("start", { entry })}
                    <SelectInput
                      value={row.assetId}
                      onValueChange={(assetId) => change(row.id, { assetId })}
                    >
                      {assets.map(({ id, file }, assetIndex) => (
                        <option key={id} value={id}>
                          {t("image", {
                            index: assetIndex + 1,
                            name: file.name,
                          })}
                        </option>
                      ))}
                    </SelectInput>
                  </label>
                )}
              </div>
              {target && (
                <ShowPageButton
                  label={t("showImage", { entry })}
                  range={ranges.get(target)}
                  onClick={() => onShowPage(target)}
                />
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  aria-label={t("nestEntry", { entry })}
                  size="sm"
                  variant="outline"
                  disabled={previousSibling?.depth !== row.depth || deepest}
                  onClick={() => changeParent(row.id, previousSibling?.id)}
                >
                  {t("nest")}
                </Button>
                <Button
                  aria-label={t("promoteEntry", { entry })}
                  size="sm"
                  variant="outline"
                  disabled={!parent}
                  onClick={() => changeParent(row.id, parent?.parentId)}
                >
                  {t("promote")}
                </Button>
                <Button
                  aria-label={t("removeEntry", { entry })}
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onChange(
                      getChapterRows(
                        removeChapterMarker(markers, row),
                        assets,
                        true
                      )
                    )
                  }
                >
                  {t("remove")}
                </Button>
              </div>
            </div>
          );
        })}
        <Button
          className="justify-self-start"
          size="sm"
          variant="outline"
          disabled={markers.length >= maxChapters}
          onClick={() => {
            const targeted = new Set(rows.map(({ assetId }) => assetId));
            const asset =
              assets.find(({ id }) => !targeted.has(id)) ?? assets[0];
            onChange([
              ...markers,
              {
                assetId: asset.id,
                id: crypto.getRandomValues(new Uint32Array(4)).join("-"),
                title: "",
              },
            ]);
          }}
        >
          {t("add")}
        </Button>
      </fieldset>
      {(preview.length > maxChapters ||
        !chapterTitlesFit(getChapterEntries(preview))) && (
        <p className="m-0 text-sm text-destructive">{t("invalid")}</p>
      )}
      <p className="mt-3 mb-1 font-medium">{t("preview")}</p>
      {preview.length > 0 ? (
        <ChapterPreview
          assets={assets}
          nodes={chapterTree(preview)}
          ranges={ranges}
        />
      ) : (
        <p className="m-0 text-sm text-muted-foreground">{t("automatic")}</p>
      )}
    </details>
  );
};
