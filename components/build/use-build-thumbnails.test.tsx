// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getBuildThumbnail } from "#lib/build-thumbnail";

import { useBuildThumbnails } from "./use-build-thumbnails";

vi.mock(import("#lib/build-thumbnail"), async (importOriginal) => ({
  ...(await importOriginal()),
  getBuildThumbnail: vi.fn<typeof getBuildThumbnail>(),
}));

const dimensions = {
  original: { height: 3000, width: 4000 },
  oriented: { height: 3000, width: 4000 },
};
const first = {
  file: new File(["first"], "001.png", { type: "image/png" }),
  url: "blob:original-first",
};
const second = {
  file: new File(["second"], "002.png", { type: "image/png" }),
  url: "blob:original-second",
};

describe(useBuildThumbnails, () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sizes thumbnails for the device and reuses them after reordering", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:first-thumbnail")
      .mockReturnValueOnce("blob:second-thumbnail");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const thumbnail = new Blob(["thumbnail"], { type: "image/png" });
    vi.mocked(getBuildThumbnail).mockResolvedValue({
      dimensions,
      oriented: thumbnail,
      original: thumbnail,
    });
    const { result, rerender, unmount } = renderHook(
      ({ previews }) => useBuildThumbnails(previews),
      { initialProps: { previews: [first, second] } }
    );

    await waitFor(() => {
      expect(result.current.size).toBe(2);
    });
    const firstThumbnail = result.current.get(first.file);

    expect({
      sizes: vi.mocked(getBuildThumbnail).mock.calls.map((call) => call[2]),
      urls: firstThumbnail?.urls,
    }).toStrictEqual({
      sizes: [256, 256],
      urls: {
        oriented: "blob:first-thumbnail",
        original: "blob:first-thumbnail",
      },
    });

    rerender({ previews: [second, first] });

    expect({
      cached: result.current.get(first.file) === firstThumbnail,
      decodes: vi.mocked(getBuildThumbnail).mock.calls.length,
      urls: createObjectURL.mock.calls.length,
    }).toStrictEqual({ cached: true, decodes: 2, urls: 2 });

    rerender({ previews: [second] });

    expect(result.current.has(first.file)).toBeFalsy();

    unmount();

    expect(revokeObjectURL.mock.calls).toStrictEqual([
      ["blob:first-thumbnail"],
      ["blob:second-thumbnail"],
    ]);
  });

  it("discards a thumbnail that finishes after its source was removed", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const { promise, resolve } =
      Promise.withResolvers<Awaited<ReturnType<typeof getBuildThumbnail>>>();
    vi.mocked(getBuildThumbnail).mockReturnValue(promise);
    const { result, rerender } = renderHook(
      ({ previews }) => useBuildThumbnails(previews),
      { initialProps: { previews: [first] } }
    );

    await waitFor(() => {
      expect(getBuildThumbnail).toHaveBeenCalledOnce();
    });
    const signal = vi.mocked(getBuildThumbnail).mock.lastCall?.[3];
    rerender({ previews: [] });

    expect(signal?.aborted).toBeTruthy();

    await act(async () => {
      const thumbnail = new Blob(["thumbnail"], { type: "image/png" });
      resolve({ dimensions, oriented: thumbnail, original: thumbnail });
      await promise;
    });

    expect(result.current.size).toBe(0);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
