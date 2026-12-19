import { Suspense } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { InfoPopover } from "#components/ui/info-popover";
import {
  defaultCustomImageQuality,
  getBuildImageQuality,
  imageFormats,
  imagePresets,
  maxBuildQualityLongEdge,
} from "#lib/build-quality";
import type { ImageQualityValues } from "#lib/build-quality";
import { useAppConfig } from "#lib/hooks";

import { SelectInput } from "../ui/select-input";
import { Skeleton } from "../ui/skeleton";
import { TextInput } from "../ui/text-input";

interface BuildQualityControlsProps {
  id: string;
  value: ImageQualityValues;
  onChange: (value: ImageQualityValues) => void;
  disabled: boolean;
}

const ConfiguredQualitySettings = ({
  id,
  value,
  onChange,
  disabled,
}: BuildQualityControlsProps) => {
  const t = useClientMessages();
  const limits = useAppConfig();
  const defaults = defaultCustomImageQuality(limits);
  const quality = getBuildImageQuality(value, limits);
  const maxEdge = maxBuildQualityLongEdge(limits);

  return (
    <>
      {value.preset === "custom" ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-sm">
            {t("build.imageQuality.longEdge")}
            <TextInput
              aria-invalid={!quality}
              aria-describedby={quality ? undefined : `${id}-limits`}
              disabled={disabled}
              inputMode="numeric"
              value={value.longEdge ?? String(defaults.longEdge)}
              onValueChange={(longEdge) => onChange({ ...value, longEdge })}
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t("build.imageQuality.jpegQuality")}
            <TextInput
              aria-invalid={!quality}
              aria-describedby={quality ? undefined : `${id}-limits`}
              disabled={disabled || value.format === "png"}
              inputMode="numeric"
              value={value.jpegQuality ?? String(defaults.jpegQuality)}
              onValueChange={(jpegQuality) =>
                onChange({ ...value, jpegQuality })
              }
            />
          </label>
          <p
            id={`${id}-limits`}
            className={`col-span-2 m-0 text-sm ${quality ? "text-muted-foreground" : "text-destructive"}`}
          >
            {t("build.imageQuality.limits", { max: maxEdge })}
          </p>
        </div>
      ) : (
        quality &&
        quality.preset !== "original" && (
          <output className="m-0 text-sm text-muted-foreground">
            {value.format === "png"
              ? t("build.imageQuality.resolution", { edge: quality.longEdge })
              : t("build.imageQuality.settings", {
                  edge: quality.longEdge,
                  quality: quality.jpegQuality,
                })}
          </output>
        )
      )}
      <div className="grid gap-1 text-sm">
        <div className="flex items-center gap-1">
          <label htmlFor={`${id}-format`}>
            {t("build.imageQuality.format")}
          </label>
          <InfoPopover
            label={t("common.infoFor", {
              topic: t("build.imageQuality.format"),
            })}
          >
            <p id={`${id}-format-help`} className="m-0">
              {t(`build.imageQuality.${value.format}Help`)}
            </p>
          </InfoPopover>
        </div>
        <SelectInput
          aria-describedby={`${id}-format-help`}
          disabled={disabled}
          id={`${id}-format`}
          value={value.format}
          onValueChange={(name) => {
            const format = imageFormats.find((option) => option === name);
            if (format) {
              onChange({ ...value, format });
            }
          }}
        >
          {imageFormats.map((format) => (
            <option key={format} value={format}>
              {t(`build.imageQuality.${format}`)}
            </option>
          ))}
        </SelectInput>
      </div>
    </>
  );
};

export const BuildQualityControls = (props: BuildQualityControlsProps) => {
  const { id, value, onChange, disabled } = props;
  const t = useClientMessages();

  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-1">
        <label className="font-medium" htmlFor={id}>
          {t("build.imageQuality.label")}
        </label>
        <InfoPopover
          label={t("common.infoFor", { topic: t("build.imageQuality.label") })}
        >
          <p id={`${id}-help`} className="m-0">
            {t(
              value.preset === "original"
                ? "build.imageQuality.originalHelp"
                : "build.imageQuality.previewHelp"
            )}
          </p>
        </InfoPopover>
      </div>
      <SelectInput
        aria-describedby={`${id}-help`}
        id={id}
        disabled={disabled}
        value={value.preset}
        onValueChange={(name) => {
          const preset = imagePresets.find((option) => option === name);
          if (preset) {
            onChange({ ...value, preset });
          }
        }}
      >
        {imagePresets.map((preset) => (
          <option key={preset} value={preset}>
            {t(`build.imageQuality.${preset}`)}
          </option>
        ))}
      </SelectInput>

      {value.preset !== "original" && (
        <Suspense fallback={<Skeleton className="h-20" />}>
          <ConfiguredQualitySettings {...props} />
        </Suspense>
      )}
    </div>
  );
};
