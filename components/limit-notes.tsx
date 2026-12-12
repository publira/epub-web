"use client";

import { Suspense } from "react";
import type { IntlShape } from "react-intl";
import { useIntl } from "react-intl";

import type { AppConfig } from "#lib/config";
import { formatMiBFromBytes, formatSecondsFromMs } from "#lib/format";
import { useAppConfig } from "#lib/hooks";

import { Skeleton } from "./ui/skeleton";

/** The limits a form names, in the order it lists them. */
export type LimitKind =
  | "requestSize"
  | "pages"
  | "assetSize"
  | "imagePixels"
  | "timeout";

const formatLimit = (
  intl: IntlShape,
  config: AppConfig,
  kind: LimitKind
): string | null => {
  switch (kind) {
    case "requestSize": {
      return config.maxUploadMB > 0
        ? intl.formatMessage(
            { id: "limits.requestSize" },
            { size: config.maxUploadMB }
          )
        : null;
    }
    case "pages": {
      return config.maxPages > 0
        ? intl.formatMessage({ id: "limits.pages" }, { max: config.maxPages })
        : null;
    }
    case "assetSize": {
      return config.maxAssetBytes > 0
        ? intl.formatMessage(
            { id: "limits.assetSize" },
            { size: formatMiBFromBytes(intl, config.maxAssetBytes) }
          )
        : null;
    }
    case "imagePixels": {
      return config.maxImagePixels > 0
        ? intl.formatMessage(
            { id: "limits.imagePixels" },
            { max: config.maxImagePixels }
          )
        : null;
    }
    case "timeout": {
      return config.requestTimeoutMs > 0
        ? intl.formatMessage(
            { id: "limits.timeout" },
            {
              label: formatSecondsFromMs(intl, config.requestTimeoutMs),
              seconds: config.requestTimeoutMs / 1000,
            }
          )
        : null;
    }
    default: {
      return null;
    }
  }
};

interface LimitNotesProps {
  kinds: readonly LimitKind[];
  title: string;
}

const LimitNotesSection = ({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) => (
  <section className="mt-3 border border-border bg-surface p-3">
    <h3 className="m-0 text-sm font-medium">{title}</h3>
    <div className="mt-2 grid gap-2 sm:grid-cols-2">{children}</div>
  </section>
);

const ConfiguredLimitNotes = ({ kinds, title }: LimitNotesProps) => {
  const intl = useIntl();
  const config = useAppConfig();
  const items = kinds
    .map((kind) => formatLimit(intl, config, kind))
    .filter((item) => item !== null);

  if (items.length === 0) {
    return null;
  }

  return (
    <LimitNotesSection title={title}>
      {items.map((item) => (
        <p
          key={item}
          className="m-0 border border-border bg-card px-3 py-2 text-sm text-muted-foreground"
        >
          {item}
        </p>
      ))}
    </LimitNotesSection>
  );
};

/** The limits of the running server, which stream in after the page. */
export const LimitNotes = ({ kinds, title }: LimitNotesProps) => (
  <Suspense
    fallback={
      <LimitNotesSection title={title}>
        {kinds.map((kind) => (
          <Skeleton className="h-9" key={kind} />
        ))}
      </LimitNotesSection>
    }
  >
    <ConfiguredLimitNotes kinds={kinds} title={title} />
  </Suspense>
);
