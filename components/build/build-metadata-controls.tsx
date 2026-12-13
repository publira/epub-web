import { useTranslations } from "next-intl";

import type { BuildMetadata } from "#lib/publication";

import { Button } from "../ui/button";
import { SelectInput } from "../ui/select-input";
import { TextInput } from "../ui/text-input";
import type { BuildAuthor, BuildImport, MetadataValues } from "./build-draft";

const listFields = [
  "publishers",
  "descriptions",
  "subjects",
  "rights",
  "contributors",
] as const;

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
  const t = useTranslations("build.metadata");

  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <label className="grid gap-1">
        {t("identifierMode")}
        <SelectInput
          value={value.reuseIdentifier ? "reuse" : "new"}
          onValueChange={(mode) =>
            onChange({ ...value, reuseIdentifier: mode === "reuse" })
          }
        >
          <option value="new">{t("newIdentifier")}</option>
          <option value="reuse">{t("reuseIdentifier")}</option>
        </SelectInput>
      </label>
      {value.reuseIdentifier && (
        <label className="grid gap-1">
          {t("identifier")}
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
          {t(field)}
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
            {t("creatorSortKey", { name: author.value })}
            <TextInput
              maxLength={4096}
              value={author.fileAs ?? ""}
              onValueChange={(key) => onAuthorSortKey(author.id, key)}
            />
          </label>
        ))}
      {listFields.map((field) => {
        const entries = value[field] ?? [];
        return (
          <fieldset key={field} className="grid gap-1.5">
            <legend className="font-medium">{t(field)}</legend>
            {entries.map((entry, index) => (
              <div
                // Values are edited in order, without reordering controls.
                // oxlint-disable-next-line react/no-array-index-key -- These controls are keyed by their field positions.
                key={index}
                className="flex items-start gap-2"
              >
                <textarea
                  aria-label={t("listEntry", {
                    field: t(field),
                    index: index + 1,
                  })}
                  className="min-h-10 w-full rounded-control border border-input bg-card px-3 py-2 text-sm"
                  maxLength={4096}
                  rows={field === "descriptions" ? 3 : 1}
                  value={entry}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      [field]: entries.with(index, event.target.value),
                    })
                  }
                />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={t("removeEntry", {
                    field: t(field),
                    index: index + 1,
                  })}
                  onClick={() =>
                    onChange({ ...value, [field]: entries.toSpliced(index, 1) })
                  }
                >
                  {t("remove")}
                </Button>
              </div>
            ))}
            <Button
              className="justify-self-start"
              size="sm"
              variant="outline"
              disabled={disabled || entries.length >= 16}
              onClick={() => onChange({ ...value, [field]: [...entries, ""] })}
            >
              {t("addEntry", { field: t(field) })}
            </Button>
          </fieldset>
        );
      })}
      <label className="grid gap-1">
        {t("renditionSpread")}
        <SelectInput
          value={value.renditionSpread ?? ""}
          onValueChange={(spread) =>
            onChange({
              ...value,
              renditionSpread: spreads.find((option) => option === spread),
            })
          }
        >
          <option value="">{t("default")}</option>
          {spreads.map((spread) => (
            <option key={spread} value={spread}>
              {t(spread)}
            </option>
          ))}
        </SelectInput>
      </label>
      <label className="grid gap-1">
        {t("renditionOrientation")}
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
          <option value="">{t("default")}</option>
          {orientations.map((orientation) => (
            <option key={orientation} value={orientation}>
              {t(orientation)}
            </option>
          ))}
        </SelectInput>
      </label>
    </fieldset>
  );
};

export const getBuildMetadata = (
  value: MetadataValues,
  authors: BuildAuthor[]
): BuildMetadata | undefined => {
  const { reuseIdentifier, identifier, ...rest } = value;
  const creators = authors.flatMap(({ value: name, fileAs }) =>
    name.trim()
      ? [{ fileAs: fileAs?.trim() || undefined, name: name.trim() }]
      : []
  );
  const metadata = {
    ...rest,
    creators: creators.some(({ fileAs }) => fileAs) ? creators : undefined,
    identifier: reuseIdentifier ? identifier?.trim() : undefined,
  };
  return Object.values(metadata).some(Boolean) ? metadata : undefined;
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
  const t = useTranslations("build.metadata");
  const summary = [
    source.metadata.title,
    source.metadata.creators?.map(({ name }) => name).join(", "),
    source.metadata.language,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className="grid gap-2 rounded-control border border-border p-3">
      <h3 className="m-0 font-medium">{t("importTitle")}</h3>
      {summary && <p className="m-0 break-words">{summary}</p>}
      <p className="m-0 text-sm text-muted-foreground">
        {t("importDescription")}
      </p>
      <p className="m-0 text-sm text-muted-foreground">{t("rebuildLimits")}</p>
      {source.metadata.omitted && <p className="m-0 text-sm">{t("omitted")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled} onClick={onApply}>
          {t("apply")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={onKeep}
        >
          {t("keepDraft")}
        </Button>
      </div>
    </section>
  );
};
