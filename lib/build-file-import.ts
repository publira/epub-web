import {
  compareBuildPaths,
  createBuildAsset,
  isBuildImageFile,
  validateBuildEntries,
} from "./build";
import type { BuildAsset, BuildEntrySize } from "./build";
import type { AppConfig } from "./config";
import { formatMiBFromBytes } from "./format";
import { localized } from "./i18n";
import type { LocalizedText } from "./i18n";
import { imageMimeTypes } from "./image";
import { readZipEntries, readZipEntry, ZipError } from "./zip-archive";

/** Files and folders the visitor chose, before anything in them is read. */
export interface BuildSelection {
  directories: readonly FileSystemDirectoryEntry[];
  files: readonly File[];
}

/** An import that failed for a reason the visitor can act on. */
export class BuildFileImportError extends Error {
  text: LocalizedText;

  constructor(text: LocalizedText, options?: ErrorOptions) {
    super("The files could not be imported.", options);
    this.name = "BuildFileImportError";
    this.text = text;
  }
}

/** The most files and folders one import looks at, images or not. */
export const maxImportEntries = 10_000;

/** What one import may read where the deployment sets no higher limit. */
const defaultImportBytes = 1024 ** 3;

const archiveTypes = new Set([
  "application/vnd.comicbook+zip",
  "application/x-cbz",
  "application/x-zip-compressed",
  "application/zip",
]);

/** For the `accept` attribute. Not every system knows a type for `.cbz`. */
export const buildFileTypes = ["image/*", ".zip", ".cbz", ...archiveTypes].join(
  ","
);

const isArchive = (file: File) =>
  archiveTypes.has(file.type) || /\.(?:cbz|zip)$/iu.test(file.name);

/** Whether a selection holds anything besides separately chosen files. */
export const needsBuildFileImport = ({ directories, files }: BuildSelection) =>
  directories.length > 0 ||
  files.some((file) => file.webkitRelativePath || isArchive(file));

/**
 * Tells dropped folders from files, which `DataTransfer.files` does not. The
 * browser only answers during the drop event.
 */
export const readDroppedSelection = (
  files: readonly File[],
  transfer?: DataTransfer
): BuildSelection => {
  const directories: FileSystemDirectoryEntry[] = [];
  const dropped: File[] = [];
  for (const item of transfer?.items ?? []) {
    if (item.kind === "file") {
      const entry = item.webkitGetAsEntry?.();
      const file = entry?.isDirectory ? null : item.getAsFile();
      if (entry?.isDirectory) {
        directories.push(entry as FileSystemDirectoryEntry);
      } else if (file) {
        dropped.push(file);
      }
    }
  }
  return directories.length > 0
    ? { directories, files: dropped }
    : { directories, files };
};

// Folders in which systems and network drives keep data of their own, such as
// previews that would pass for pages.
const systemFolders = new Set([
  "#recycle",
  "$recycle.bin",
  "@eadir",
  "__macosx",
  "system volume information",
]);

const isIgnoredName = (name: string) =>
  name.startsWith(".") || systemFolders.has(name.toLowerCase());

const getImageType = (name: string) => {
  const extension = /\.(?<extension>[^.]+)$/u
    .exec(name)
    ?.groups?.extension.toLowerCase();
  return extension && Object.hasOwn(imageMimeTypes, extension)
    ? imageMimeTypes[extension]
    : null;
};

/** The type of an image to import, or null for anything to leave out. */
const getImportType = (segments: readonly string[]) =>
  segments.some(isIgnoredName) ? null : getImageType(segments.at(-1) ?? "");

/** An image that was found but not read yet. */
interface ImportCandidate {
  path: string;
  read: (signal: AbortSignal) => Promise<File>;
  size: number;
}

const fromFile = (file: File, path: string): ImportCandidate => ({
  path,
  read: () => Promise.resolve(file),
  size: file.size,
});

const tooManyFiles = () =>
  new BuildFileImportError(
    localized("build.fileImport.error.tooManyFiles", { max: maxImportEntries })
  );

/** Counts what an import looks at, across all of its folders and archives. */
const createEntryCounter = () => {
  let remaining = maxImportEntries;
  return {
    remaining: () => remaining,
    take: (count: number) => {
      remaining -= count;
      if (remaining < 0) {
        throw tooManyFiles();
      }
    },
  };
};

type EntryCounter = ReturnType<typeof createEntryCounter>;

/** Whether a path in an archive is absolute or leads out of it. */
const isUnsafePath = (path: string) =>
  path.startsWith("/") ||
  /^[a-z]:\//iu.test(path) ||
  path.includes("\0") ||
  path.split("/").includes("..");

const listArchive = async (
  archive: File,
  counter: EntryCounter
): Promise<ImportCandidate[]> => {
  const entries = await readZipEntries(archive, counter.remaining());
  counter.take(entries.length);
  return entries.flatMap((entry) => {
    const segments = entry.name
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".");
    const type =
      entry.isFile && !entry.isHidden ? getImportType(segments) : null;
    // Uploads refuse a filename with control characters.
    if (isUnsafePath(entry.name) || (type && /\p{Cc}/u.test(entry.name))) {
      throw new BuildFileImportError(
        localized("build.fileImport.error.unsafePath", { name: archive.name })
      );
    }
    if (!type) {
      return [];
    }
    return [
      {
        path: [archive.name, ...segments].join("/"),
        read: async (signal: AbortSignal) =>
          new File(
            await readZipEntry(archive, entry, signal),
            segments.at(-1) ?? "",
            { lastModified: entry.lastModified ?? archive.lastModified, type }
          ),
        size: entry.size,
      },
    ];
  });
};

const readDirectoryBatch = (reader: FileSystemDirectoryReader) => {
  const batch = Promise.withResolvers<FileSystemEntry[]>();
  reader.readEntries(batch.resolve, batch.reject);
  return batch.promise;
};

const readFileEntry = (entry: FileSystemFileEntry) => {
  const file = Promise.withResolvers<File>();
  entry.file(file.resolve, file.reject);
  return file.promise;
};

const listDirectory = async (
  root: FileSystemDirectoryEntry,
  counter: EntryCounter,
  signal: AbortSignal
): Promise<ImportCandidate[]> => {
  const candidates: ImportCandidate[] = [];
  const pending = [{ directory: root, path: root.name }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { directory, path: parent } = next;
    const reader = directory.createReader();
    // Each call returns some of the entries, and an empty list at the end.
    for (
      let batch = await readDirectoryBatch(reader);
      batch.length > 0;
      batch = await readDirectoryBatch(reader)
    ) {
      signal.throwIfAborted();
      counter.take(batch.length);
      for (const entry of batch) {
        const path = `${parent}/${entry.name}`;
        if (entry.isDirectory && !isIgnoredName(entry.name)) {
          pending.push({ directory: entry as FileSystemDirectoryEntry, path });
        } else if (entry.isFile && getImportType([entry.name])) {
          const file = await readFileEntry(entry as FileSystemFileEntry);
          candidates.push(fromFile(file, path));
        }
      }
    }
  }
  return candidates;
};

/** Explains a failure while reading one of the selected files or folders. */
const toImportError = (error: unknown, name: string) => {
  if (error instanceof BuildFileImportError) {
    return error;
  }
  if (error instanceof ZipError) {
    return error.code === "tooManyFiles"
      ? tooManyFiles()
      : new BuildFileImportError(
          localized(`build.fileImport.error.${error.code}`, { name }),
          { cause: error }
        );
  }
  return new BuildFileImportError(
    localized("build.fileImport.error.unreadable", { name }),
    { cause: error }
  );
};

const explain = async <T>(
  name: string,
  signal: AbortSignal,
  task: () => Promise<T>
): Promise<T> => {
  try {
    const result = await task();
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw toImportError(error, name);
  }
};

const listFile = async (
  file: File,
  counter: EntryCounter,
  maxBytes: number
): Promise<ImportCandidate[]> => {
  if (file.webkitRelativePath) {
    counter.take(1);
    // The visitor chose the folder itself, whatever its name.
    const [, ...segments] = file.webkitRelativePath.split("/");
    return getImportType(segments)
      ? [fromFile(file, file.webkitRelativePath)]
      : [];
  }
  if (!isArchive(file)) {
    return isBuildImageFile(file) ? [fromFile(file, file.name)] : [];
  }
  if (file.size > maxBytes) {
    throw new BuildFileImportError(({ locale, t }) =>
      t("build.fileImport.error.tooLarge", {
        name: file.name,
        size: formatMiBFromBytes(locale, maxBytes),
      })
    );
  }
  return await listArchive(file, counter);
};

export interface BuildFileImportProgress {
  completed: number;
  total: number;
}

interface BuildFileImportOptions {
  limits: Pick<AppConfig, "maxAssetBytes" | "maxPages" | "maxUploadMB">;
  onProgress: (progress: BuildFileImportProgress) => void;
  /** The page list as it is once the images are found. */
  readEntries: () => readonly BuildEntrySize[];
  signal: AbortSignal;
}

/**
 * Finds the images in the selected files, archives, and folders, and returns
 * them as pages in the natural order of their paths. Nothing is extracted
 * unless everything fits the limits together with the current pages.
 */
export const importBuildFiles = async (
  { directories, files }: BuildSelection,
  { limits, onProgress, readEntries, signal }: BuildFileImportOptions
): Promise<BuildAsset[]> => {
  const counter = createEntryCounter();
  const maxBytes = Math.max(
    defaultImportBytes,
    limits.maxUploadMB * 1024 * 1024
  );
  const found: { candidate: ImportCandidate; source: string }[] = [];
  const add = async (
    source: string,
    list: () => Promise<ImportCandidate[]>
  ) => {
    for (const candidate of await explain(source, signal, list)) {
      found.push({ candidate, source });
    }
  };
  for (const file of files) {
    await add(file.name, () => listFile(file, counter, maxBytes));
  }
  for (const directory of directories) {
    await add(directory.name, () => listDirectory(directory, counter, signal));
  }
  if (found.length === 0) {
    throw new BuildFileImportError(
      localized("build.fileImport.error.noImages")
    );
  }

  const limitError = validateBuildEntries(
    [
      ...readEntries(),
      ...found.map(({ candidate: { size } }) => ({ file: { size } })),
    ],
    limits
  );
  if (limitError) {
    throw new BuildFileImportError(limitError);
  }
  const totalBytes = found.reduce(
    (sum, { candidate }) => sum + candidate.size,
    0
  );
  if (totalBytes > maxBytes) {
    throw new BuildFileImportError(({ locale, t }) =>
      t("build.fileImport.error.imagesTooLarge", {
        size: formatMiBFromBytes(locale, maxBytes),
      })
    );
  }

  const assets: BuildAsset[] = [];
  onProgress({ completed: 0, total: found.length });
  for (const { candidate, source } of found.toSorted((a, b) =>
    compareBuildPaths(a.candidate.path, b.candidate.path)
  )) {
    const file = await explain(source, signal, () => candidate.read(signal));
    assets.push({ ...createBuildAsset(file), path: candidate.path });
    onProgress({ completed: assets.length, total: found.length });
  }
  return assets;
};
