// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readStoredImage } from "#lib/input-encryption";
import type { StoredImage } from "#lib/uploads";

import { useSourceURL } from "./use-source-url";

vi.mock(import("#lib/input-encryption"), async (importOriginal) => ({
  ...(await importOriginal()),
  readStoredImage: vi.fn<typeof readStoredImage>(),
}));

const file: StoredImage = {
  id: "asset",
  lastModified: 1,
  name: "page.png",
  project: "project",
  size: 5,
  type: "image/png",
  url: "/stored",
};
const plain = { file, url: file.url };
const encrypted = {
  file: { ...file, encrypted: true as const },
  url: file.url,
};

describe(useSourceURL, () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it("uses the URL of a source that needs no decryption", () => {
    const { result } = renderHook(() => useSourceURL(plain));

    expect(result.current).toBe("/stored");
    expect(readStoredImage).not.toHaveBeenCalled();
  });

  it("shows a decrypted image until it is unmounted", async () => {
    vi.mocked(readStoredImage).mockResolvedValue(new Blob(["image"]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:decrypted");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const { result, unmount } = renderHook(() => useSourceURL(encrypted));

    expect(result.current).toBeUndefined();

    await waitFor(() => expect(result.current).toBe("blob:decrypted"));

    expect(revokeObjectURL).not.toHaveBeenCalled();

    unmount();

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:decrypted");
  });

  it("creates no URL for an image that arrives after unmounting", async () => {
    const { promise, resolve } = Promise.withResolvers<Blob>();
    vi.mocked(readStoredImage).mockReturnValue(promise);
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const { unmount } = renderHook(() => useSourceURL(encrypted));
    unmount();

    expect(vi.mocked(readStoredImage).mock.lastCall?.[1].aborted).toBeTruthy();

    await act(async () => {
      resolve(new Blob(["image"]));
      await promise;
    });

    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
