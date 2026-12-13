export const parseFilename = (
  contentDisposition: string | null,
  fallback: string
): string => {
  if (!contentDisposition) {
    return fallback;
  }

  const utf8Match = contentDisposition.match(
    /filename\*=UTF-8''(?<name>[^;]+)/iu
  );
  if (utf8Match?.groups?.name) {
    return decodeURIComponent(utf8Match.groups.name);
  }

  const match = contentDisposition.match(/filename="?(?<name>[^";]+)"?/iu);
  return match?.groups?.name ?? fallback;
};

export const triggerURLDownload = (url: string, filename: string): void => {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
};

export const triggerDownload = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  triggerURLDownload(url, filename);
  URL.revokeObjectURL(url);
};

/**
 * A link to the current path with `name` set to `value`, or left out for
 * null, keeping the other parameters of `query`.
 */
export const getQueryHref = (
  query: URLSearchParams | null,
  name: string,
  value: string | null
): string => {
  const params = new URLSearchParams(query ?? undefined);
  if (value === null) {
    params.delete(name);
  } else {
    params.set(name, value);
  }

  return `?${params}`;
};
