// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SortableImagePreviewList } from "#components/build/sortable-image-preview-list";
import { ExtractedImagesGallery } from "#components/extract/extracted-images-gallery";
import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { createBuildAsset } from "#lib/build";
import type { BuildEntry } from "#lib/build";
import { getBuildThumbnail } from "#lib/build-thumbnail";
import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";

import { useBuildPagePlan } from "../build/use-build-page-plan";

vi.mock(import("#lib/build-thumbnail"), { spy: true });

const images = [
  { height: 900, name: "portrait.png", width: 600 },
  { height: 600, name: "landscape.png", width: 900 },
  { height: 900, name: "last.png", width: 600 },
];

const limits = Promise.resolve<AppConfig>({
  directUploads: false,
  maxAssetBytes: 0,
  maxImageLongEdge: 0,
  maxImagePixels: 0,
  maxPages: 0,
  maxUploadMB: 0,
  requestTimeoutMs: 0,
  supportedLanguages: ["en"],
});

const BuildPreview = ({
  direction,
  entries,
}: {
  direction: "ltr" | "rtl";
  entries: BuildEntry[];
}) => {
  const settings = {
    cover: false,
    direction,
    splitPolicy: "keep",
    spread: "center",
  } as const;
  return (
    <SortableImagePreviewList
      activeId={null}
      chapters={new Map()}
      isSubmitting={false}
      onDragCancel={() => {}}
      onDragEnd={() => {}}
      onDragStart={() => {}}
      onImageOptions={() => {}}
      onInsertBlank={() => {}}
      onRemoveImage={() => {}}
      onReplaceImage={() => {}}
      pageElementId={(id) => id}
      plan={useBuildPagePlan(entries, settings, "epub")}
      qualityValues={{
        format: "auto",
        jpegQuality: null,
        longEdge: null,
        preset: "original",
      }}
      sensors={[]}
      settings={settings}
      title="Build preview"
      uploads={null}
      viewport={{ mode: "original" }}
    />
  );
};

const renderBuildPreview = async (direction: "ltr" | "rtl") => {
  const entries = images.map(({ name }) =>
    createBuildAsset(new File(["image"], name, { type: "image/png" }))
  );
  vi.mocked(getBuildThumbnail).mockImplementation((file) => {
    const size = images.find(({ name }) => name === file.name) ?? images[0];
    return Promise.resolve({
      dimensions: { oriented: size, original: size },
      oriented: null,
      original: null,
    });
  });

  await act(async () => {
    render(
      <AppConfigContext value={limits}>
        <TestIntlProvider>
          <BuildPreview direction={direction} entries={entries} />
        </TestIntlProvider>
      </AppConfigContext>
    );
    await limits;
  });
};

const renderExtractPreview = (readingDirection: "ltr" | "rtl") =>
  render(
    <TestIntlProvider>
      <ExtractedImagesGallery
        downloadFormat="zip"
        downloading={false}
        hasMetadata
        isNew={false}
        items={images.map(({ name }) => ({
          key: name,
          mimeType: "image/png",
          name,
          sizeLabel: "1 KiB",
          url: `blob:${name}`,
        }))}
        onDownloadFormat={() => {}}
        onDownloadImage={() => {}}
        onDownloadSelected={() => {}}
        onSeen={() => {}}
        onSelectionChange={() => {}}
        onToggle={() => {}}
        onTransfer={() => {}}
        readingDirection={readingDirection}
        selected={[]}
        spreadStartIndex={1}
        transferDisabled={false}
        transferred={0}
        viewerTitle="Extract preview"
      />
    </TestIntlProvider>
  );

describe("comic viewer entry points", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        disconnect = vi.fn<() => void>();
        observe = vi.fn<() => void>();
      }
    );
    // jsdom does not implement native dialog methods or Escape dismissal.
    Object.defineProperties(HTMLDialogElement.prototype, {
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
          this.dispatchEvent(new Event("close"));
        },
      },
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["ltr", "rtl"] as const)(
    "shows Build navigation and keeps page details inside the %s reading area",
    async (direction) => {
      await renderBuildPreview(direction);
      const opener = screen.getByRole<HTMLButtonElement>("button", {
        name: "Open in the comic viewer",
      });
      fireEvent.click(opener);

      const dialog = within(
        screen.getByRole("dialog", { name: "Build preview" })
      );
      const viewport = dialog.getByRole("region", { name: "Comic pages" });
      const navigation = dialog.getByRole("navigation", {
        name: "Page navigation",
      });
      const previous = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Previous page",
      });
      const next = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Next page",
      });
      const progress = dialog.getByRole<HTMLProgressElement>("progressbar", {
        name: "Reading progress",
      });

      expect({
        direction: navigation.getAttribute("dir"),
        nextDisabled: next.disabled,
        previousDisabled: previous.disabled,
        progress: progress.value,
        status: dialog.getByRole("status").textContent,
      }).toStrictEqual({
        direction,
        nextDisabled: false,
        previousDisabled: true,
        progress: 1,
        status: "1 / 3",
      });

      // Keep the page caption and canvas together, in a sibling of the controls.
      const caption = within(viewport).getByText("600 × 900 px · Center", {
        selector: "figcaption",
      });

      expect({
        canvas: caption.previousElementSibling?.querySelector("img")?.alt,
        navigation: viewport.nextElementSibling,
        progressInNavigation: navigation.contains(progress),
      }).toStrictEqual({
        canvas: "portrait.png",
        navigation,
        progressInNavigation: true,
      });

      fireEvent.keyDown(viewport, {
        key: direction === "rtl" ? "ArrowLeft" : "ArrowRight",
      });

      expect({
        previousDisabled: previous.disabled,
        progress: progress.value,
        status: dialog.getByRole("status").textContent,
      }).toStrictEqual({
        previousDisabled: false,
        progress: 2,
        status: "2 / 3",
      });

      fireEvent.click(previous);

      expect(dialog.getByRole("status").textContent).toBe("1 / 3");
    }
  );

  it.each(["ltr", "rtl"] as const)(
    "shows Extract navigation and handles arrows from the %s dialog controls",
    (direction) => {
      renderExtractPreview(direction);
      fireEvent.click(
        screen.getByRole("button", { name: "Open in the comic viewer" })
      );
      const dialog = within(
        screen.getByRole("dialog", { name: "Extract preview" })
      );
      const close = dialog.getByRole("button", {
        name: "Close the comic viewer",
      });
      const previous = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Previous page",
      });
      const next = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Next page",
      });

      expect({
        nextDisabled: next.disabled,
        previousDisabled: previous.disabled,
        status: dialog.getByRole("status").textContent,
      }).toStrictEqual({
        nextDisabled: false,
        previousDisabled: true,
        status: "1 / 3",
      });

      fireEvent.keyDown(close, {
        key: direction === "rtl" ? "ArrowLeft" : "ArrowRight",
      });

      expect({
        nextDisabled: next.disabled,
        status: dialog.getByRole("status").textContent,
      }).toStrictEqual({ nextDisabled: true, status: "2–3 / 3" });

      fireEvent.keyDown(previous, {
        key: direction === "rtl" ? "ArrowRight" : "ArrowLeft",
      });

      expect(dialog.getByRole("status").textContent).toBe("1 / 3");

      fireEvent.click(close);

      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );
});
