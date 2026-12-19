import { useClientMessages } from "#components/i18n/client-messages";
import { buildProfileSchema, publicationProfiles } from "#lib/build-profile";
import type {
  BuildProfile,
  BuildProfileReport,
  PublicationProfile,
} from "#lib/build-profile";

import { Button } from "../ui/button";
import { SelectInput } from "../ui/select-input";

interface BuildProfileControlsProps {
  disabled: boolean;
  id: string;
  value: BuildProfile;
  onChange: (value: BuildProfile) => void;
  onApplyJPEG: () => void;
}

export const BuildProfileControls = ({
  disabled,
  id,
  value,
  onChange,
  onApplyJPEG,
}: BuildProfileControlsProps) => {
  const t = useClientMessages();

  return (
    <div className="grid gap-2">
      <label className="font-medium" htmlFor={id}>
        {t("build.profile.label")}
      </label>
      <SelectInput
        aria-describedby={value === "none" ? undefined : `${id}-scope`}
        disabled={disabled}
        id={id}
        value={value}
        onValueChange={(next) => {
          const parsed = buildProfileSchema.safeParse(next);
          if (parsed.success) {
            onChange(parsed.data);
          }
        }}
      >
        <option value="none">{t("build.profile.none")}</option>
        {publicationProfiles.map((profile) => (
          <option key={profile} value={profile}>
            {t(`build.profile.names.${profile}`)}
          </option>
        ))}
      </SelectInput>
      {value !== "none" && (
        <>
          <p className="m-0 text-sm text-muted-foreground" id={`${id}-scope`}>
            {t(`build.profile.checks.${value}`)} {t("build.profile.scope")}
          </p>
          <div>
            <Button
              aria-describedby={`${id}-jpeg-help`}
              disabled={disabled}
              onClick={onApplyJPEG}
              type="button"
              variant="outline"
            >
              {t("build.profile.applyJPEG")}
            </Button>
            <p
              className="mt-1 mb-0 text-sm text-muted-foreground"
              id={`${id}-jpeg-help`}
            >
              {t("build.profile.jpegHelp")}
            </p>
          </div>
        </>
      )}
    </div>
  );
};

export interface BuildProfileResult {
  requested: PublicationProfile;
  report?: BuildProfileReport;
}

export const BuildProfileFindings = ({
  result,
}: {
  result: BuildProfileResult | null;
}) => {
  const t = useClientMessages();
  if (!result) {
    return null;
  }
  const { report, requested } = result;
  const profile = t(`build.profile.names.${requested}`);
  if (!report) {
    return (
      <p className="m-0 text-sm">
        {t("build.profile.unavailable", { profile })}
      </p>
    );
  }

  return (
    <section
      aria-label={t("build.profile.result", { profile })}
      className="grid gap-1"
    >
      <h3 className="m-0 text-base font-medium">
        {t("build.profile.result", { profile })}
      </h3>
      {report.findings.length === 0 ? (
        <p className="m-0 text-sm">{t("build.profile.noFindings")}</p>
      ) : (
        <ul className="m-0 list-disc space-y-1 pl-5 text-sm">
          {report.findings.map(({ code, count, path, severity }) => (
            <li key={`${code}-${severity}`}>
              <strong>{t(`build.profile.severity.${severity}`)}</strong>{" "}
              {t(`build.profile.findings.${code}`, { profile })}{" "}
              {path &&
                (count === 1
                  ? path
                  : t("build.profile.examples", { count, path }))}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-sm text-muted-foreground">
        {t("build.profile.scope")}
      </p>
    </section>
  );
};
