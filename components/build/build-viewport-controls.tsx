import { useTranslations } from "next-intl";

import { InfoPopover } from "#components/ui/info-popover";
import type { ViewportValues } from "#lib/build-settings";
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
  const t = useTranslations("build.viewport");
  const common = useTranslations("common");
  const viewport = getBuildViewport(value);
  const invalid = viewport === null;

  return (
    <div className="grid gap-2">
      <label className="font-medium" htmlFor={id}>
        {t("label")}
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
        <option value="auto">{t("automatic")}</option>
        <option value="manual">{t("manual")}</option>
        <option value="original">{t("original")}</option>
      </SelectInput>
      {value.mode === "manual" && (
        <div className="grid grid-cols-2 gap-2">
          {(["width", "height"] as const).map((axis) => (
            <label key={axis} className="grid gap-1 text-sm">
              {t(axis)}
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
              {t("invalidDimensions")}
            </p>
          )}
          {viewport?.mode === "manual" && (
            <output className="col-span-2 m-0 text-sm text-muted-foreground">
              {t("dimensions", { ...viewport.dimensions })}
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
            {t("normalizeRaster")}
          </label>
          <InfoPopover
            label={common("infoFor", { topic: t("normalizeRaster") })}
          >
            <p id={`${id}-raster-description`} className="m-0">
              {t("normalizeRasterDescription")}
            </p>
          </InfoPopover>
        </div>
      )}
    </div>
  );
};
