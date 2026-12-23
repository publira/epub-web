import { useId, useState, useSyncExternalStore } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { Button } from "#components/ui/button";
import { SelectInput } from "#components/ui/select-input";
import { TextInput } from "#components/ui/text-input";
import {
  changeBuildPresets,
  decodeBuildPresets,
  maxPresetNameLength,
  readPresetStorage,
  subscribePresetStorage,
} from "#lib/build-presets";
import type { BuildPreset } from "#lib/build-presets";
import type { BuildSettings } from "#lib/build-settings";

type ApplyResult = "adjusted" | "applied" | "applyInterrupted";
type Feedback =
  | Exclude<ReturnType<typeof changeBuildPresets>, "ok">
  | ApplyResult
  | "deleted"
  | "saved"
  | "updated";

interface BuildPresetControlsProps {
  disabled: boolean;
  readSettings: () => BuildSettings;
  onApply: (preset: BuildPreset) => Promise<ApplyResult>;
}

const serverSnapshot = () => null;

export const BuildPresetControls = ({
  disabled,
  onApply,
  readSettings,
}: BuildPresetControlsProps) => {
  const t = useClientMessages("build.presets");
  const id = useId();
  const raw = useSyncExternalStore(
    subscribePresetStorage,
    readPresetStorage,
    serverSnapshot
  );
  const presets = decodeBuildPresets(raw);
  const [selectedName, setSelectedName] = useState("");
  const [name, setName] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const selected = presets?.find((preset) => preset.name === selectedName);
  const trimmedName = name.trim();
  const hasName = trimmedName.length > 0;
  const message = presets ? feedback : "storageError";

  const save = (previous?: string) => {
    const outcome = changeBuildPresets({
      name: trimmedName,
      previous,
      settings: readSettings(),
      type: "save",
    });
    if (outcome !== "ok") {
      setFeedback(outcome);
      return;
    }
    setSelectedName(trimmedName);
    setName(trimmedName);
    setFeedback(previous === undefined ? "saved" : "updated");
  };

  const remove = (preset: BuildPreset) => {
    const outcome = changeBuildPresets({ name: preset.name, type: "delete" });
    if (outcome !== "ok") {
      setFeedback(outcome);
      return;
    }
    setSelectedName("");
    setName("");
    setFeedback("deleted");
  };

  const apply = async (preset: BuildPreset) => {
    setIsApplying(true);
    setFeedback(null);
    try {
      setFeedback(await onApply(preset));
    } catch {
      setFeedback("applyInterrupted");
    }
    setIsApplying(false);
  };

  return (
    <details className="rounded-control border border-border px-3 py-2">
      <summary className="cursor-pointer font-medium">{t("label")}</summary>
      <p className="mt-2 text-sm text-muted-foreground">{t("help")}</p>
      <fieldset
        className="grid gap-3"
        disabled={disabled || isApplying || !presets}
      >
        <label className="grid gap-1.5 font-medium" htmlFor={`${id}-select`}>
          {t("savedPresets")}
          <SelectInput
            disabled={!presets?.length}
            id={`${id}-select`}
            onValueChange={(next) => {
              setSelectedName(next);
              setName(next);
              setFeedback(null);
            }}
            value={selected?.name ?? ""}
          >
            <option value="">{t("select")}</option>
            {presets?.map((preset) => (
              <option key={preset.name} value={preset.name}>
                {preset.name}
              </option>
            ))}
          </SelectInput>
        </label>
        <label className="grid gap-1.5 font-medium" htmlFor={`${id}-name`}>
          {t("name")}
          <TextInput
            // Without a form owner, Enter does not submit the build form.
            form=""
            id={`${id}-name`}
            maxLength={maxPresetNameLength}
            onValueChange={(next) => {
              setName(next);
              setFeedback(null);
            }}
            value={name}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!selected}
            onClick={() => selected && apply(selected)}
            variant="outline"
          >
            {t("apply")}
          </Button>
          <Button disabled={!hasName} onClick={() => save()} variant="outline">
            {t("save")}
          </Button>
          <Button
            disabled={!selected || !hasName}
            onClick={() => selected && save(selected.name)}
            variant="outline"
          >
            {t("update")}
          </Button>
          <Button
            disabled={!selected}
            onClick={() => selected && remove(selected)}
            variant="destructive"
          >
            {t("delete")}
          </Button>
        </div>
      </fieldset>
      <output className="mt-2 block text-sm text-muted-foreground empty:mt-0">
        {message && t(message)}
      </output>
    </details>
  );
};
