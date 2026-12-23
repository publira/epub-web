// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { createBuildAsset } from "#lib/build";
import type { BuildAsset } from "#lib/build";

import { useBuildPagePlan } from "./use-build-page-plan";

const createAsset = (name: string) =>
  createBuildAsset(new File([name], name, { type: "image/png" }));

interface ShownPlan {
  pageCount?: number;
  urls: (string | undefined)[];
}

const PlanProbe = ({ assets }: { assets: BuildAsset[] }) => {
  const { pageCount, previews, thumbnails } = useBuildPagePlan(
    assets,
    {
      cover: false,
      direction: "rtl",
      spread: "right",
      splitPolicy: "keep",
    },
    "epub"
  );
  const plan: ShownPlan = {
    pageCount,
    urls: previews.flatMap((preview) => {
      const thumbnail = preview.file && thumbnails.get(preview.file)?.urls;
      return preview.file
        ? [preview.url, thumbnail?.oriented, thumbnail?.original]
        : [];
    }),
  };
  return <output data-testid="plan">{JSON.stringify(plan)}</output>;
};

const planTree = (mode: "hidden" | "visible", assets: BuildAsset[]) => (
  <TestIntlProvider>
    <Activity mode={mode}>
      <PlanProbe assets={assets} />
    </Activity>
  </TestIntlProvider>
);

describe(useBuildPagePlan, () => {
  /** Object URLs that have been created and not yet revoked. */
  const liveURLs = new Set<string>();

  /** Waits until every image can be shown from URLs that are still live. */
  const expectPreviews = (count: number) =>
    waitFor(() => {
      const { pageCount, urls } = JSON.parse(
        screen.getByTestId("plan").textContent
      ) as ShownPlan;

      expect({
        live: urls.filter((url) => url && liveURLs.has(url)).length,
        pageCount,
      }).toStrictEqual({ live: count * 3, pageCount: count });
    });

  beforeEach(() => {
    let created = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      created += 1;
      const url = `blob:${created}` as const;
      liveURLs.add(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      liveURLs.delete(url);
    });
    // jsdom neither decodes images nor draws on a canvas.
    Object.defineProperties(HTMLImageElement.prototype, {
      decode: {
        configurable: true,
        value(this: HTMLImageElement) {
          return liveURLs.has(this.src)
            ? Promise.resolve()
            : Promise.reject(new DOMException("Revoked", "EncodingError"));
        },
      },
      naturalHeight: { configurable: true, value: 80 },
      naturalWidth: { configurable: true, value: 60 },
      offsetHeight: { configurable: true, value: 80 },
      offsetWidth: { configurable: true, value: 60 },
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn<() => void>(),
    } as unknown as RenderingContext);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      // oxlint-disable-next-line promise/prefer-await-to-callbacks -- the signature of toBlob
      (callback) => callback(new Blob(["thumbnail"]))
    );
  });

  afterEach(() => {
    cleanup();
    for (const key of [
      "decode",
      "naturalHeight",
      "naturalWidth",
      "offsetHeight",
      "offsetWidth",
    ]) {
      Reflect.deleteProperty(HTMLImageElement.prototype, key);
    }
    vi.restoreAllMocks();
    liveURLs.clear();
  });

  it.each([
    { added: [], label: "the same images" },
    { added: [createAsset("extracted.png")], label: "an image added since" },
  ])(
    "releases the previews of a hidden page and restores them with $label",
    async ({ added }) => {
      const assets = [createAsset("001.png"), createAsset("002.png")];
      const { rerender } = render(planTree("visible", assets));
      await expectPreviews(2);

      rerender(planTree("hidden", assets));

      expect(liveURLs.size).toBe(0);

      const shown = [...assets, ...added];
      rerender(planTree("visible", shown));
      await expectPreviews(shown.length);
    }
  );
});
