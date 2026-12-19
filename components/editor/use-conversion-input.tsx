import { useAppConfigPromise } from "#lib/hooks";
import { ApiError } from "#lib/mutations";
import type { UploadMode, UploadSource } from "#lib/uploads";

import { useDraftUploads } from "./editor-state";

const prepareFile = (file: File) => Promise.resolve(file);

export const useConversionInput = (mode: UploadMode) => {
  const config = useAppConfigPromise();
  const uploads = useDraftUploads(mode);
  const syncUploads = (files: readonly UploadSource[]) =>
    uploads.sync(files, prepareFile);

  const prepareUploads = async (files: readonly UploadSource[]) => {
    const { directUploads } = await config;
    if (!directUploads) {
      return;
    }

    const queue = syncUploads(files);
    if (!queue) {
      throw new ApiError(
        mode === "build" ? "no_images_provided" : "missing_epub_file",
        ""
      );
    }
    return queue.ready();
  };

  return {
    queue: uploads.queue,
    readQueue: uploads.read,
    syncUploads,
    prepareUploads,
  };
};
