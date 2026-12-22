"use client";

import { useId } from "react";

import { useAppIntl } from "#lib/hooks";
import type { Inspection } from "#lib/inspection";

type Summary = NonNullable<Inspection["summary"]>;

const InspectionDetails = ({ summary }: { summary: Summary }) => {
  const { locale, t } = useAppIntl();
  const numberFormat = new Intl.NumberFormat(locale);
  const fields = [
    [t("inspection.layout.label"), t(`inspection.layout.${summary.layout}`)],
    [
      t("inspection.direction.label"),
      t(`inspection.direction.${summary.direction}`),
    ],
    [t("inspection.spineCount"), numberFormat.format(summary.spineCount)],
    [t("inspection.imageCount"), numberFormat.format(summary.imageCount)],
    [
      t("inspection.spineImageCount"),
      summary.spineImageCount === undefined
        ? t("inspection.unavailable")
        : numberFormat.format(summary.spineImageCount),
    ],
    [t("inspection.cover"), summary.cover ?? t("inspection.coverMissing")],
    [t("inspection.title"), summary.title],
    [t("inspection.language"), summary.language],
    [
      t("inspection.creators"),
      summary.creators?.map(({ name }) => name).join(", "),
    ],
    [t("inspection.identifier"), summary.identifier],
    [t("inspection.publishers"), summary.publishers?.join(", ")],
    [t("inspection.publicationDate"), summary.publicationDate],
  ];

  return (
    <>
      <dl className="grid gap-2 sm:grid-cols-2">
        {fields.map(
          ([label, value]) =>
            value && (
              <div key={label} className="min-w-0 rounded-control bg-muted p-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="m-0 wrap-anywhere whitespace-pre-wrap">
                  {value}
                </dd>
              </div>
            )
        )}
      </dl>
      {summary.omitted && <p>{t("inspection.metadataOmitted")}</p>}
      {summary.viewports.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">
            {t("inspection.viewports")}
          </summary>
          <ul className="list-disc ps-5">
            {summary.viewports.map(({ width, height, pages }) => (
              <li key={`${width}x${height}`}>
                {t("inspection.viewport", { width, height, pages })}
              </li>
            ))}
          </ul>
          {summary.omittedViewports > 0 && (
            <p>
              {t("inspection.omittedViewports", {
                count: summary.omittedViewports,
              })}
            </p>
          )}
        </details>
      )}
      {summary.images.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">
            {t("inspection.images")}
          </summary>
          <table className="mt-2 w-full table-fixed text-start wrap-anywhere">
            <thead className="text-muted-foreground">
              <tr>
                <th scope="col" className="w-2/5 p-2 text-start">
                  {t("inspection.path")}
                </th>
                <th scope="col" className="p-2 text-start">
                  {t("inspection.format")}
                </th>
                <th scope="col" className="p-2 text-start">
                  {t("inspection.dimensions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.images.map(
                ({ path, mimeType, format: detected, dimensions }, index) => (
                  // The report can shorten long paths to the same displayed text.
                  // oxlint-disable-next-line react/no-array-index-key -- This table is a static report.
                  <tr key={index} className="border-t border-border align-top">
                    <th scope="row" className="p-2 text-start font-normal">
                      <bdi>{path}</bdi>
                    </th>
                    <td className="p-2">
                      {detected && `image/${detected}` !== mimeType
                        ? t("inspection.detectedFormat", {
                            declared: mimeType,
                            detected,
                          })
                        : mimeType}
                    </td>
                    <td className="p-2">
                      {dimensions
                        ? t("inspection.dimension", dimensions)
                        : t("inspection.unavailable")}
                    </td>
                  </tr>
                )
              )}
            </tbody>
          </table>
          {summary.imageCount > summary.images.length && (
            <p>
              {t("inspection.omittedImages", {
                count: summary.imageCount - summary.images.length,
              })}
            </p>
          )}
        </details>
      )}
    </>
  );
};

const severities = ["error", "warning", "info"] as const;

interface InspectionReportProps {
  /** Leaves only the summary open, such as above an extraction result. */
  collapsed: boolean;
  report: Inspection;
  sourceName: string;
}

export const InspectionReport = ({
  collapsed,
  report,
  sourceName,
}: InspectionReportProps) => {
  const headingId = useId();
  const { t } = useAppIntl();
  const groups = severities.map((severity) => ({
    findings: report.findings.filter(
      (finding) => finding.severity === severity
    ),
    severity,
  }));

  return (
    <section aria-labelledby={headingId} className="min-w-0 text-sm">
      <details
        className="rounded-control border border-border p-4 open:space-y-3"
        open={!collapsed}
      >
        <summary className="cursor-pointer rounded-control focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <h2 id={headingId} className="m-0 inline text-base font-semibold">
            {t("inspection.heading")}
          </h2>
          <span className="mt-1 block wrap-anywhere text-muted-foreground">
            {t("extract.source", { name: sourceName })}
          </span>
          <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {groups.map(
              ({ severity, findings }) =>
                findings.length > 0 && (
                  <span
                    key={severity}
                    className={
                      severity === "error"
                        ? "font-medium text-destructive"
                        : "font-medium"
                    }
                  >
                    {t(`inspection.counts.${severity}`, {
                      count: findings.length,
                    })}
                  </span>
                )
            )}
            {report.findings.length === 0 && (
              <output>{t("inspection.noFindings")}</output>
            )}
            {report.omittedFindings > 0 && (
              <span>
                {t("inspection.omittedFindings", {
                  count: report.omittedFindings,
                })}
              </span>
            )}
          </span>
        </summary>
        <p className="text-muted-foreground">{t("inspection.scope")}</p>
        <p>
          {t("inspection.version", {
            version: report.version || t("inspection.unavailable"),
          })}
        </p>
        {groups.map(
          ({ severity, findings }) =>
            findings.length > 0 && (
              <div key={severity}>
                <h3
                  className={
                    severity === "error"
                      ? "font-semibold text-destructive"
                      : "font-semibold"
                  }
                >
                  {t(`inspection.severity.${severity}`)}
                </h3>
                <ul className="list-disc space-y-1 ps-5 wrap-anywhere">
                  {findings.map(({ code, location, page }, index) => (
                    // The same issue can occur at multiple omitted or shortened paths.
                    // oxlint-disable-next-line react/no-array-index-key -- This list is a static report.
                    <li key={index}>
                      {t(`inspection.findings.${code}`)}
                      {(page !== undefined || location) && (
                        <span className="ms-2 text-muted-foreground">
                          {page !== undefined && t("inspection.page", { page })}{" "}
                          <bdi>{location}</bdi>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
        )}
        {report.summary && <InspectionDetails summary={report.summary} />}
      </details>
    </section>
  );
};
