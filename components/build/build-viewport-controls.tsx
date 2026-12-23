import { useClientMessages } from "#components/i18n/client-messages";
import { InfoPopover } from "#components/ui/info-popover";
import { hasFixedLayout } from "#lib/build-settings";
import type { BuildSettings, ViewportValues } from "#lib/build-settings";
import { parseViewportDimensions } from "#lib/build-viewport";
import type { BuildViewport } from "#lib/build-viewport";

import { SelectInput } from "../ui/select-input";
import { TextInput } from "../ui/text-input";

export const getBuildViewport = (
  value: ViewportValues
): BuildViewport | null => {
  const { mode, normalizeRaster } = value;
  if (mode === "original") {
    return { mode };
  }
  if (mode === "auto") {
    return { mode, normalizeRaster };
  }
  const dimensions = parseViewportDimensions(value.width, value.height);
  return dimensions && { dimensions, mode, normalizeRaster };
};

/** The viewport that applies to the chosen output, or null if it is invalid. */
export const getOutputViewport = (
  settings: Pick<BuildSettings, "layout" | "outputFormat" | "viewport">
): BuildViewport | null => {
  const { outputFormat, viewport } = settings;
  // The pages of a CBZ are the images themselves, so a page size only matters
  // when the images are resized to it.
  return !hasFixedLayout(settings) ||
    (outputFormat === "cbz" && !viewport.normalizeRaster)
    ? { mode: "original" }
    : getBuildViewport(viewport);
};

interface ViewportControlsProps {
  id: string;
  value: ViewportValues;
  onChange: (value: ViewportValues) => void;
  disabled: boolean;
}

export const BuildViewportControls = ({
  id,
  value,
  onChange,
  disabled,
}: ViewportControlsProps) => {
  const t = useClientMessages();
  const viewport = getBuildViewport(value);
  const invalid = viewport === null;

  return (
    <div className="grid gap-2">
      <label className="font-medium" htmlFor={id}>
        {t("build.viewport.label")}
      </label>
      <SelectInput
        id={id}
        value={value.mode}
        onValueChange={(mode) => {
          if (mode === "auto" || mode === "manual" || mode === "original") {
            onChange({ ...value, mode });
          }
        }}
        disabled={disabled}
      >
        <option value="auto">{t("build.viewport.automatic")}</option>
        <option value="manual">{t("build.viewport.manual")}</option>
        <option value="original">{t("build.viewport.original")}</option>
      </SelectInput>
      {value.mode === "manual" && (
        <div className="grid grid-cols-2 gap-2">
          {(["width", "height"] as const).map((axis) => (
            <label key={axis} className="grid gap-1 text-sm">
              {t(`build.viewport.${axis}`)}
              <TextInput
                value={value[axis]}
                onValueChange={(dimension) =>
                  onChange({ ...value, [axis]: dimension })
                }
                inputMode="numeric"
                disabled={disabled}
                aria-invalid={invalid}
                aria-describedby={invalid ? `${id}-error` : undefined}
              />
            </label>
          ))}
          {invalid && (
            <p
              id={`${id}-error`}
              className="col-span-2 m-0 text-sm text-destructive"
            >
              {t("build.viewport.invalidDimensions")}
            </p>
          )}
          {viewport?.mode === "manual" && (
            <output className="col-span-2 m-0 text-sm text-muted-foreground">
              {t("build.viewport.dimensions", { ...viewport.dimensions })}
            </output>
          )}
        </div>
      )}
      {value.mode !== "original" && (
        <div className="flex items-center gap-1 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.normalizeRaster}
              onChange={(event) =>
                onChange({ ...value, normalizeRaster: event.target.checked })
              }
              disabled={disabled}
              aria-describedby={`${id}-raster-description`}
              className="size-4 shrink-0 rounded-control border-input accent-primary"
            />
            {t("build.viewport.normalizeRaster")}
          </label>
          <InfoPopover
            label={t("common.infoFor", {
              topic: t("build.viewport.normalizeRaster"),
            })}
          >
            <p id={`${id}-raster-description`} className="m-0">
              {t("build.viewport.normalizeRasterDescription")}
            </p>
          </InfoPopover>
        </div>
      )}
    </div>
  );
};
