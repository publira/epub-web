import type { BuildAsset, BuildEntrySize } from "#lib/build";
import { BuildFileImportError, importBuildFiles } from "#lib/build-file-import";
import type {
  BuildFileImportProgress,
  BuildSelection,
} from "#lib/build-file-import";
import { useAppConfigPromise } from "#lib/hooks";
import type { LocalizedText } from "#lib/i18n";

import { useDraftState } from "../editor/editor-state";

type BuildFileImportResult =
  | { assets: BuildAsset[] }
  | { error: LocalizedText };

/** The running import, which survives a language switch like the draft. */
const useRunningBuildFileImport = () =>
  useDraftState<AbortController | null>("build.fileImport", null);

export const useBuildFileImportProgress = () =>
  useDraftState<BuildFileImportProgress | null>(
    "build.fileImportProgress",
    null
  );

/** Turns a failure into its message, and a cancellation into null. */
const toResult = async (
  signal: AbortSignal,
  task: () => Promise<BuildAsset[]>
): Promise<BuildFileImportResult | null> => {
  try {
    const assets = await task();
    return signal.aborted ? null : { assets };
  } catch (error) {
    if (signal.aborted) {
      return null;
    }
    if (error instanceof BuildFileImportError) {
      return { error: error.text };
    }
    throw error;
  }
};

export const useBuildFileImport = () => {
  const config = useAppConfigPromise();
  const [running, setRunning, readRunning] = useRunningBuildFileImport();
  const [, setProgress] = useBuildFileImportProgress();

  /** Returns null when it is canceled, or when another import is running. */
  const importFiles = async (
    selection: BuildSelection,
    readEntries: () => readonly BuildEntrySize[]
  ): Promise<BuildFileImportResult | null> => {
    if (readRunning()) {
      return null;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setProgress(null);
    setRunning(controller);
    return await toResult(signal, async () =>
      importBuildFiles(selection, {
        limits: await config,
        onProgress: setProgress,
        readEntries,
        signal,
      })
    ).finally(() => setRunning(null));
  };

  return {
    cancelImport: () => readRunning()?.abort(),
    importFiles,
    isImporting: running !== null,
  };
};
