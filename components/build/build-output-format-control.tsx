import { useClientMessages } from "#components/i18n/client-messages";
import {
  buildOutputFormatNames,
  buildOutputFormats,
} from "#lib/build-settings";
import type { BuildOutputFormat } from "#lib/build-settings";

import { SelectInput } from "../ui/select-input";

export const BuildOutputFormatControl = ({
  disabled,
  id,
  value,
  onChange,
}: {
  disabled: boolean;
  id: string;
  value: BuildOutputFormat;
  onChange: (value: BuildOutputFormat) => void;
}) => {
  const t = useClientMessages("build.outputFormat");
  const helpId = `${id}-help`;
  return (
    <div className="grid gap-1.5">
      <label className="font-medium" htmlFor={id}>
        {t("label")}
      </label>
      <SelectInput
        aria-describedby={value === "cbz" ? helpId : undefined}
        disabled={disabled}
        id={id}
        onValueChange={(next) => {
          const format = buildOutputFormats.find((name) => name === next);
          if (format) {
            onChange(format);
          }
        }}
        value={value}
      >
        {buildOutputFormats.map((format) => (
          <option key={format} value={format}>
            {buildOutputFormatNames[format]}
          </option>
        ))}
      </SelectInput>
      {value === "cbz" && (
        <p className="m-0 text-sm text-muted-foreground" id={helpId}>
          {t("cbzHelp")}
        </p>
      )}
    </div>
  );
};
