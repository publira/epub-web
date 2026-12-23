import { cn } from "cn";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { Badge } from "#components/ui/badge";
import { Button, buttonVariants } from "#components/ui/button";
import { Dialog, DialogContent } from "#components/ui/dialog";
import { SelectInput } from "#components/ui/select-input";
import { buildRotations } from "#lib/build";
import type {
  BuildImageOptions,
  BuildImageSplit,
  BuildRotation,
  BuildSplitPolicy,
} from "#lib/build";
import { buildOutputFormatNames } from "#lib/build-settings";
import type { BuildOutputFormat } from "#lib/build-settings";
import { formatLastModified } from "#lib/format";

import { BuildPageImage } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import type { BuildEntryPreview } from "./image-preview-cards";
import { formatOutputPages } from "./use-build-page-plan";
import type { BuildOutputPages } from "./use-build-page-plan";

interface BuildPageSettingsDialogProps {
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  outputFormat: BuildOutputFormat;
  range?: BuildOutputPages | null;
  /** One-based position among the images, without blank pages. */
  imageNumber: number;
  imageCount: number;
  chapters?: readonly string[];
  splitPolicy: BuildSplitPolicy;
  disabled: boolean;
  isCover: boolean;
  canSplit: boolean;
  previousId?: string;
  nextId?: string;
  onClose: () => void;
  onNavigate: (id: string) => void;
  onInsertBlank: (id: string) => void;
  onReplace: (id: string, file: File) => void;
  onOptions: (id: string, options: BuildImageOptions) => void;
}

interface ControlProps {
  id: string;
  "aria-describedby": string;
}

/** A setting with its inherited value, or a way back to it once overridden. */
const PageOption = ({
  label,
  inherited,
  note,
  overridden,
  disabled,
  onReset,
  children,
}: {
  label: string;
  /** Left out while the setting does not apply. */
  inherited?: string;
  note?: string;
  overridden: boolean;
  disabled: boolean;
  onReset: () => void;
  children: (props: ControlProps) => ReactNode;
}) => {
  const t = useClientMessages("build.pageEdits");
  const id = useId();
  const statusId = `${id}-status`;
  return (
    <div className="grid content-start gap-1.5">
      <label className="font-medium" htmlFor={id}>
        {label}
      </label>
      {children({ "aria-describedby": statusId, id })}
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
        <div id={statusId} className="grid min-w-0 gap-1">
          {overridden ? (
            <Badge className="justify-self-start">{t("overridden")}</Badge>
          ) : (
            inherited && <span>{inherited}</span>
          )}
          {note && <span>{note}</span>}
        </div>
        {overridden && (
          <Button
            aria-label={t("resetOption", { option: label })}
            disabled={disabled}
            onClick={() => {
              onReset();
              // The button goes away with the override.
              document
                .querySelector<HTMLElement>(`#${CSS.escape(id)}`)
                ?.focus();
            }}
            size="sm"
            variant="outline"
          >
            {t("reset")}
          </Button>
        )}
      </div>
    </div>
  );
};

type OptionProps = Pick<
  BuildPageSettingsDialogProps,
  "preview" | "layout" | "disabled" | "onOptions"
>;

const SplitOption = ({
  preview: { id, name, options },
  layout,
  disabled,
  canSplit,
  outputFormat,
  splitPolicy,
  onOptions,
}: OptionProps &
  Pick<
    BuildPageSettingsDialogProps,
    "canSplit" | "outputFormat" | "splitPolicy"
  >) => {
  const t = useClientMessages("build");
  let note: string | undefined;
  if (!canSplit) {
    note = t("imageOptions.tooNarrow");
  } else if (layout) {
    note = t(
      layout.pages.length === 2
        ? "pageEdits.resultSplit"
        : "pageEdits.resultIntact",
      { format: buildOutputFormatNames[outputFormat] }
    );
  }
  return (
    <PageOption
      label={t("imageOptions.splitLabel")}
      inherited={t("pageEdits.bookSetting", {
        value: t(
          splitPolicy === "auto"
            ? "imageOptions.splitLandscape"
            : "imageOptions.keep"
        ),
      })}
      note={note}
      overridden={!!options.split && options.split !== "auto"}
      disabled={disabled}
      onReset={() => onOptions(id, { split: undefined })}
    >
      {(control) => (
        <SelectInput
          {...control}
          aria-label={t("imageOptions.splitFor", { name })}
          disabled={disabled}
          onValueChange={(value) =>
            onOptions(id, { split: value as BuildImageSplit })
          }
          value={options.split ?? "auto"}
        >
          <option value="auto">{t("imageOptions.auto")}</option>
          <option value="split" disabled={!canSplit}>
            {t("imageOptions.split")}
          </option>
          <option value="keep">{t("imageOptions.keep")}</option>
        </SelectInput>
      )}
    </PageOption>
  );
};

const RotationOption = ({
  preview: { id, name, options },
  disabled,
  onOptions,
}: OptionProps) => {
  const t = useClientMessages("build.pageEdits");
  return (
    <PageOption
      label={t("rotation")}
      inherited={t("defaultValue", { value: t("angle", { angle: 0 }) })}
      overridden={!!options.rotation}
      disabled={disabled}
      onReset={() => onOptions(id, { rotation: undefined })}
    >
      {(control) => (
        <SelectInput
          {...control}
          aria-label={t("rotationFor", { name })}
          disabled={disabled}
          onValueChange={(value) =>
            onOptions(id, { rotation: Number(value) as BuildRotation })
          }
          value={String(options.rotation ?? 0)}
        >
          {buildRotations.map((angle) => (
            <option key={angle} value={angle}>
              {t("angle", { angle })}
            </option>
          ))}
        </SelectInput>
      )}
    </PageOption>
  );
};

const PlacementOption = ({
  preview: { id, name, options },
  layout,
  disabled,
  onOptions,
}: OptionProps) => {
  const t = useClientMessages("build");
  const isSplit = options.split === "split" || layout?.pages.length === 2;
  const side = layout?.pages[0].placement;
  const automatic = side
    ? t("pageEdits.automaticSide", { side: t(`spread.${side}`) })
    : t("imageOptions.autoPlacement");
  return (
    <PageOption
      label={t("imageOptions.placementLabel")}
      inherited={isSplit ? undefined : automatic}
      note={isSplit ? t("pageEdits.splitNote") : undefined}
      overridden={
        !isSplit && !!options.placement && options.placement !== "auto"
      }
      disabled={disabled}
      onReset={() => onOptions(id, { placement: undefined })}
    >
      {(control) => (
        <SelectInput
          {...control}
          aria-label={t("imageOptions.placementFor", { name })}
          disabled={disabled || isSplit}
          onValueChange={(value) =>
            onOptions(id, {
              placement: value as BuildImageOptions["placement"],
            })
          }
          value={options.placement ?? "auto"}
        >
          <option value="auto">{t("imageOptions.autoPlacement")}</option>
          <option value="center">{t("spread.center")}</option>
          <option value="left">{t("spread.left")}</option>
          <option value="right">{t("spread.right")}</option>
        </SelectInput>
      )}
    </PageOption>
  );
};

const BackgroundOption = ({
  preview: { file, id, name, options },
  disabled,
  onOptions,
}: OptionProps) => {
  const t = useClientMessages("build.pageEdits");
  const { background } = options;
  return (
    <PageOption
      label={t("background")}
      inherited={t("defaultValue", {
        value: t(file ? "noBackground" : "white"),
      })}
      overridden={!!background}
      disabled={disabled}
      onReset={() => onOptions(id, { background: undefined })}
    >
      {(control) => (
        <div className="flex items-center gap-2">
          <input
            {...control}
            aria-label={t("backgroundFor", { name })}
            className="h-10 w-12 cursor-pointer rounded-control border border-input bg-card p-1 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
            disabled={disabled}
            onChange={(event) =>
              onOptions(id, { background: event.currentTarget.value })
            }
            type="color"
            value={background ?? "#ffffff"}
          />
          {file && (
            <Button
              disabled={disabled}
              onClick={() => onOptions(id, { background: "#ffffff" })}
              size="sm"
              variant="outline"
            >
              {t("setBackground")}
            </Button>
          )}
        </div>
      )}
    </PageOption>
  );
};

const PagePreview = ({
  preview,
  layout,
  range,
}: Pick<BuildPageSettingsDialogProps, "preview" | "layout" | "range">) => {
  const t = useClientMessages();
  const { file, name } = preview;
  const url = file ? preview.url : undefined;
  return (
    <div
      className={cn(
        "flex h-[min(28dvh,20rem)] gap-1 rounded-control bg-muted p-2 md:h-[min(56dvh,30rem)]",
        layout?.pages[0].placement === "right" && "flex-row-reverse"
      )}
    >
      {layout
        ? layout.pages.map((page, index) => (
            <figure
              key={page.offset}
              className="m-0 flex min-w-0 flex-1 flex-col gap-1"
            >
              <div className="[container-type:size] flex min-h-0 flex-1 items-center justify-center">
                <BuildPageImage
                  layout={layout}
                  name={index === 0 ? name : ""}
                  page={page}
                  url={url}
                />
              </div>
              <figcaption className="text-center text-xs text-muted-foreground">
                {range &&
                  `${t("build.pageEdits.outputPage", {
                    format: range.format,
                    page: range.first + index,
                  })} · `}
                {t(`build.spread.${page.placement}`)}
              </figcaption>
            </figure>
          ))
        : url && (
            <img
              src={url}
              alt={name}
              className="h-full w-full object-contain"
            />
          )}
    </div>
  );
};

export const BuildPageSettingsDialog = ({
  preview,
  layout,
  outputFormat,
  range,
  imageNumber,
  imageCount,
  chapters,
  splitPolicy,
  disabled,
  isCover,
  canSplit,
  previousId,
  nextId,
  onClose,
  onNavigate,
  onInsertBlank,
  onReplace,
  onOptions,
}: BuildPageSettingsDialogProps) => {
  const t = useClientMessages();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { id, file, name } = preview;
  const optionProps = { disabled, layout, onOptions, preview };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  // The buttons stay focusable at either end, so moving through the pages with
  // the keyboard does not drop the focus on the last one.
  const navigationButton = (
    target: string | undefined,
    label: string,
    icon: ReactNode
  ) => (
    <Button
      aria-disabled={!target}
      aria-label={label}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={() => target && onNavigate(target)}
      size="icon"
      title={label}
      variant="outline"
    >
      {icon}
    </Button>
  );

  return (
    <Dialog
      aria-describedby={`${titleId}-page`}
      aria-labelledby={titleId}
      // The scroll padding keeps a focused control clear of the sticky preview.
      className="max-h-[92dvh] w-[min(56rem,calc(100%-1rem))] max-md:[@media(min-height:36rem)]:scroll-pt-[calc(28dvh+9rem)]"
      dialogRef={dialogRef}
      onClose={onClose}
    >
      <DialogContent className="grid gap-4 p-4 sm:p-6 md:grid-cols-2">
        <div className="top-0 z-10 -mt-4 grid min-w-0 content-start gap-3 self-start bg-card pt-4 pb-1 sm:-mt-6 sm:pt-6 [@media(min-height:36rem)]:sticky">
          <header className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="m-0 text-lg font-medium">
                {t("build.pageEdits.settings")}
              </h2>
              <output
                id={`${titleId}-page`}
                className="grid gap-0.5 text-sm text-muted-foreground"
              >
                <span className="truncate" dir="auto" title={name}>
                  {name}
                </span>
                <span className="tabular-nums">
                  {[
                    file &&
                      t("build.pageEdits.imagePositionOf", {
                        count: imageCount,
                        index: imageNumber,
                      }),
                    range && formatOutputPages(t, range),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </output>
            </div>
            <nav
              aria-label={t("build.pageEdits.navigation")}
              className="flex shrink-0 gap-2"
            >
              {navigationButton(
                previousId,
                t("build.pageEdits.previousPage"),
                <ChevronLeft aria-hidden="true" size={18} />
              )}
              {navigationButton(
                nextId,
                t("build.pageEdits.nextPage"),
                <ChevronRight aria-hidden="true" size={18} />
              )}
            </nav>
          </header>
          <PagePreview
            key={id}
            preview={preview}
            layout={layout}
            range={range}
          />
        </div>
        <div className="grid min-w-0 content-start gap-4">
          {(isCover || !!chapters?.length) && (
            <div className="flex flex-wrap gap-1.5">
              {isCover && <Badge>{t("build.viewport.cover")}</Badge>}
              {chapters?.map((title, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- chapters may share a title
                <Badge key={index}>
                  <span className="truncate" title={title}>
                    {t("build.pageEdits.chapterStart", { title })}
                  </span>
                </Badge>
              ))}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-1">
            {isCover && (
              <p className="m-0 text-sm text-muted-foreground sm:col-span-full">
                {t("build.pageEdits.coverNote")}
              </p>
            )}
            {file && <RotationOption {...optionProps} />}
            {file && !isCover && (
              <SplitOption
                {...optionProps}
                canSplit={canSplit}
                outputFormat={outputFormat}
                splitPolicy={splitPolicy}
              />
            )}
            {/* The pages of a CBZ have no sides. */}
            {!isCover && outputFormat === "epub" && (
              <PlacementOption {...optionProps} />
            )}
            <BackgroundOption {...optionProps} />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            {file && (
              <label
                className={cn(
                  buttonVariants({ variant: "outline" }),
                  "focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50"
                )}
              >
                {t("build.imageOptions.replace")}
                <input
                  accept="image/*"
                  aria-label={t("build.imageOptions.replaceNamed", { name })}
                  className="sr-only"
                  disabled={disabled}
                  onChange={(event) => {
                    const replacement = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (replacement) {
                      onReplace(id, replacement);
                    }
                  }}
                  type="file"
                />
              </label>
            )}
            <Button
              aria-label={t("build.pageEdits.insertAfter", { name })}
              disabled={disabled}
              onClick={() => onInsertBlank(id)}
              variant="outline"
            >
              <Plus aria-hidden="true" size={16} />
              {t("build.pageEdits.insertBlank")}
            </Button>
            <Button
              className="ml-auto"
              onClick={() => dialogRef.current?.close()}
            >
              {t("build.pageEdits.closeSettings")}
            </Button>
          </div>
          {file && (
            <p className="m-0 text-xs text-muted-foreground">
              {t("build.pageEdits.lastModified", {
                date: formatLastModified(t.locale, preview.lastModified),
              })}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
