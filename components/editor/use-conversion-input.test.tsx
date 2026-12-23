// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getAppConfig } from "#lib/config";
import { createDrafts } from "#lib/editor-drafts";
import { AppConfigContext } from "#lib/hooks";
import { UploadQueue } from "#lib/uploads";

import { EditorStateProvider } from "./editor-state";
import { useConversionInput } from "./use-conversion-input";

const wrapper = (directUploads: boolean) => {
  const config = Promise.resolve({ ...getAppConfig({}), directUploads });
  const drafts = createDrafts();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <AppConfigContext value={config}>
      <EditorStateProvider drafts={drafts}>{children}</EditorStateProvider>
    </AppConfigContext>
  );
  return Wrapper;
};

describe(useConversionInput, () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("leaves inputs for multipart conversion when direct uploads are disabled", async () => {
    const sync = vi.spyOn(UploadQueue.prototype, "sync");
    const { result } = renderHook(() => useConversionInput("build"), {
      wrapper: wrapper(false),
    });

    await expect(
      result.current.prepareUploads([new File([], "page.png")])
    ).resolves.toBeUndefined();
    expect(result.current.queue).toBeNull();
    expect(sync).not.toHaveBeenCalled();
  });

  it("syncs the existing queue before waiting for upload references", async () => {
    const refs = { assets: ["asset"], project: "project" };
    const sync = vi
      .spyOn(UploadQueue.prototype, "sync")
      .mockImplementation(() => {});
    const ready = vi
      .spyOn(UploadQueue.prototype, "ready")
      .mockImplementation(() => {
        expect(sync).toHaveBeenCalledTimes(2);

        return Promise.resolve(refs);
      });
    const file = new File(["data"], "book.epub", {
      type: "application/epub+zip",
    });
    const { result } = renderHook(() => useConversionInput("extract"), {
      wrapper: wrapper(true),
    });

    act(() => {
      result.current.syncUploads([file]);
    });
    const { queue } = result.current;
    await act(async () => {
      await expect(
        result.current.prepareUploads([file])
      ).resolves.toStrictEqual(refs);
    });

    expect(result.current.queue).toBe(queue);
    expect(ready.mock.contexts).toStrictEqual([queue]);
    expect(sync).toHaveBeenLastCalledWith([file], expect.any(Function));
    await expect(sync.mock.calls[1][1](file)).resolves.toBe(file);
  });

  it.each([
    ["build", "no_images_provided"],
    ["extract", "missing_epub_file"],
  ] as const)("reports missing inputs for %s", async (mode, code) => {
    const { result } = renderHook(() => useConversionInput(mode), {
      wrapper: wrapper(true),
    });

    await expect(result.current.prepareUploads([])).rejects.toMatchObject({
      code,
    });
    expect(result.current.queue).toBeNull();
  });
});
