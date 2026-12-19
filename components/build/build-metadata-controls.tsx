import { useClientMessages } from "#components/i18n/client-messages";
import {
  buildMetadataListFields,
  createBuildMetadataRow,
} from "#lib/build-draft";
import type {
  BuildAuthor,
  BuildImport,
  MetadataValues,
} from "#lib/build-draft";

import { Button } from "../ui/button";
import { SelectInput } from "../ui/select-input";
import { TextInput } from "../ui/text-input";

const textFields = ["titleFileAs", "publicationDate"] as const;
const orientations = ["auto", "landscape", "portrait"] as const;
const spreads = ["auto", "both", "landscape", "none", "portrait"] as const;

interface BuildMetadataControlsProps {
  authors: BuildAuthor[];
  disabled: boolean;
  onAuthorSortKey: (id: string, key: string) => void;
  onChange: (value: MetadataValues) => void;
  value: MetadataValues;
}

export const BuildMetadataControls = ({
  authors,
  disabled,
  onAuthorSortKey,
  onChange,
  value,
}: BuildMetadataControlsProps) => {
  const t = useClientMessages();

  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <label className="grid gap-1">
        {t("build.metadata.identifierMode")}
        <SelectInput
          value={value.reuseIdentifier ? "reuse" : "new"}
          onValueChange={(mode) =>
            onChange({ ...value, reuseIdentifier: mode === "reuse" })
          }
        >
          <option value="new">{t("build.metadata.newIdentifier")}</option>
          <option value="reuse">{t("build.metadata.reuseIdentifier")}</option>
        </SelectInput>
      </label>
      {value.reuseIdentifier && (
        <label className="grid gap-1">
          {t("build.metadata.identifier")}
          <TextInput
            required
            maxLength={4096}
            value={value.identifier ?? ""}
            onValueChange={(identifier) => onChange({ ...value, identifier })}
          />
        </label>
      )}
      {textFields.map((field) => (
        <label key={field} className="grid gap-1">
          {t(`build.metadata.${field}`)}
          <TextInput
            maxLength={4096}
            value={value[field] ?? ""}
            onValueChange={(text) => onChange({ ...value, [field]: text })}
          />
        </label>
      ))}
      {authors
        .filter(({ value: name }) => name.trim())
        .map((author) => (
          <label key={author.id} className="grid gap-1">
            {t("build.metadata.creatorSortKey", { name: author.value })}
            <TextInput
              maxLength={4096}
              value={author.fileAs ?? ""}
              onValueChange={(key) => onAuthorSortKey(author.id, key)}
            />
          </label>
        ))}
      {buildMetadataListFields.map((field) => {
        const entries = value[field] ?? [];
        return (
          <fieldset key={field} className="grid gap-1.5">
            <legend className="font-medium">
              {t(`build.metadata.${field}`)}
            </legend>
            {entries.map((entry, index) => (
              <div key={entry.id} className="flex items-start gap-2">
                <textarea
                  aria-label={t("build.metadata.listEntry", {
                    field: t(`build.metadata.${field}`),
                    index: index + 1,
                  })}
                  className="min-h-10 w-full rounded-control border border-input bg-card px-3 py-2 text-sm"
                  maxLength={4096}
                  rows={field === "descriptions" ? 3 : 1}
                  value={entry.value}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      [field]: entries.with(index, {
                        ...entry,
                        value: event.target.value,
                      }),
                    })
                  }
                />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={t("build.metadata.removeEntry", {
                    field: t(`build.metadata.${field}`),
                    index: index + 1,
                  })}
                  onClick={() =>
                    onChange({ ...value, [field]: entries.toSpliced(index, 1) })
                  }
                >
                  {t("build.metadata.remove")}
                </Button>
              </div>
            ))}
            <Button
              className="justify-self-start"
              size="sm"
              variant="outline"
              disabled={disabled || entries.length >= 16}
              onClick={() =>
                onChange({
                  ...value,
                  [field]: [...entries, createBuildMetadataRow()],
                })
              }
            >
              {t("build.metadata.addEntry", {
                field: t(`build.metadata.${field}`),
              })}
            </Button>
          </fieldset>
        );
      })}
      <label className="grid gap-1">
        {t("build.metadata.renditionSpread")}
        <SelectInput
          value={value.renditionSpread ?? ""}
          onValueChange={(spread) =>
            onChange({
              ...value,
              renditionSpread: spreads.find((option) => option === spread),
            })
          }
        >
          <option value="">{t("build.metadata.default")}</option>
          {spreads.map((spread) => (
            <option key={spread} value={spread}>
              {t(`build.metadata.${spread}`)}
            </option>
          ))}
        </SelectInput>
      </label>
      <label className="grid gap-1">
        {t("build.metadata.renditionOrientation")}
        <SelectInput
          value={value.renditionOrientation ?? ""}
          onValueChange={(orientation) =>
            onChange({
              ...value,
              renditionOrientation: orientations.find(
                (option) => option === orientation
              ),
            })
          }
        >
          <option value="">{t("build.metadata.default")}</option>
          {orientations.map((orientation) => (
            <option key={orientation} value={orientation}>
              {t(`build.metadata.${orientation}`)}
            </option>
          ))}
        </SelectInput>
      </label>
    </fieldset>
  );
};

interface BuildImportNoticeProps {
  source: BuildImport;
  disabled: boolean;
  onApply: () => void;
  onKeep: () => void;
}

export const BuildImportNotice = ({
  source,
  disabled,
  onApply,
  onKeep,
}: BuildImportNoticeProps) => {
  const t = useClientMessages();
  const summary = [
    source.metadata.title,
    source.metadata.creators?.map(({ name }) => name).join(", "),
    source.metadata.language,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className="grid gap-2 rounded-control border border-border p-3">
      <h3 className="m-0 font-medium">{t("build.metadata.importTitle")}</h3>
      {summary && <p className="m-0 break-words">{summary}</p>}
      <p className="m-0 text-sm text-muted-foreground">
        {t("build.metadata.importDescription")}
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        {t("build.metadata.rebuildLimits")}
      </p>
      {source.metadata.omitted && (
        <p className="m-0 text-sm">{t("build.metadata.omitted")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled} onClick={onApply}>
          {t("build.metadata.apply")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={onKeep}
        >
          {t("build.metadata.keepDraft")}
        </Button>
      </div>
    </section>
  );
};
