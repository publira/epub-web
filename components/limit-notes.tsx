"use client";

import { Suspense } from "react";

import type { AppConfig } from "#lib/config";
import { formatMiBFromBytes, formatSecondsFromMs } from "#lib/format";
import { useAppConfig, useAppIntl } from "#lib/hooks";
import type { AppIntl } from "#lib/i18n";

import { Skeleton } from "./ui/skeleton";

/** The limits a form names, in the order it lists them. */
export type LimitKind =
  | "requestSize"
  | "pages"
  | "assetSize"
  | "imagePixels"
  | "imageLongEdge"
  | "timeout";

const formatLimit = (
  { locale, t }: AppIntl,
  config: AppConfig,
  kind: LimitKind
): string | null => {
  switch (kind) {
    case "requestSize": {
      return config.maxUploadMB > 0
        ? t("limits.requestSize", { size: config.maxUploadMB })
        : null;
    }
    case "pages": {
      return config.maxPages > 0
        ? t("limits.pages", { max: config.maxPages })
        : null;
    }
    case "assetSize": {
      return config.maxAssetBytes > 0
        ? t("limits.assetSize", {
            size: formatMiBFromBytes(locale, config.maxAssetBytes),
          })
        : null;
    }
    case "imagePixels": {
      return config.maxImagePixels > 0
        ? t("limits.imagePixels", { max: config.maxImagePixels })
        : null;
    }
    case "imageLongEdge": {
      return config.maxImageLongEdge > 0
        ? t("limits.imageLongEdge", { max: config.maxImageLongEdge })
        : null;
    }
    case "timeout": {
      return config.requestTimeoutMs > 0
        ? t("limits.timeout", {
            label: formatSecondsFromMs(locale, config.requestTimeoutMs),
            seconds: config.requestTimeoutMs / 1000,
          })
        : null;
    }
    default: {
      return null;
    }
  }
};

interface LimitNotesProps {
  compact?: boolean;
  kinds: readonly LimitKind[];
  title: string;
}

const LimitNotesSection = ({
  children,
  compact,
  title,
}: {
  children: React.ReactNode;
  compact: boolean;
  title: string;
}) => (
  <section
    className={
      compact
        ? "mt-3 border-t border-border pt-2"
        : "mt-3 border border-border bg-surface p-3"
    }
  >
    <h3 className="m-0 text-sm font-medium">{title}</h3>
    <ul
      className={
        compact
          ? "mt-1 grid list-disc gap-0.5 pl-4"
          : "mt-2 grid list-none gap-2 sm:grid-cols-2"
      }
    >
      {children}
    </ul>
  </section>
);

const ConfiguredLimitNotes = ({
  compact = false,
  kinds,
  title,
}: LimitNotesProps) => {
  const intl = useAppIntl();
  const config = useAppConfig();
  const items = kinds
    .map((kind) => formatLimit(intl, config, kind))
    .filter((item) => item !== null);

  if (items.length === 0) {
    return null;
  }

  return (
    <LimitNotesSection compact={compact} title={title}>
      {items.map((item) => (
        <li
          key={item}
          className={
            compact
              ? "text-sm text-muted-foreground"
              : "border border-border bg-card px-3 py-2 text-sm text-muted-foreground"
          }
        >
          {item}
        </li>
      ))}
    </LimitNotesSection>
  );
};

/** The limits of the running server, which stream in after the page. */
export const LimitNotes = ({
  compact = false,
  kinds,
  title,
}: LimitNotesProps) => (
  <Suspense
    fallback={
      <LimitNotesSection compact={compact} title={title}>
        {kinds.map((kind) => (
          <li key={kind}>
            <Skeleton className={compact ? "h-5" : "h-9"} />
          </li>
        ))}
      </LimitNotesSection>
    }
  >
    <ConfiguredLimitNotes compact={compact} kinds={kinds} title={title} />
  </Suspense>
);
