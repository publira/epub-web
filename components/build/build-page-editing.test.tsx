// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import type { BuildImageOptions } from "#lib/build";
import { getEmptyBuildValues } from "#lib/build-draft";
import type { BuildValues } from "#lib/build-draft";
import { getBuildThumbnail } from "#lib/build-thumbnail";
import type { AppConfig } from "#lib/config";
import { createDrafts } from "#lib/editor-drafts";
import { AppConfigContext } from "#lib/hooks";

import { EditorStateProvider } from "../editor/editor-state";
import { BuildForm } from "./build-form";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

vi.mock(import("#lib/build-thumbnail"), { spy: true });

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

const asset = (id: string, options: BuildImageOptions = {}) => ({
  file: new File([id], `${id}.png`, { type: "image/png" }),
  id,
  options,
});

const renderForm = async (values: Partial<BuildValues>) => {
  const drafts = createDrafts();
  drafts.set("build.values", { ...getEmptyBuildValues(), ...values });
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorStateProvider drafts={drafts}>
          <AppConfigContext value={limits}>
            <TestIntlProvider>
              <BuildForm />
            </TestIntlProvider>
          </AppConfigContext>
        </EditorStateProvider>
      </QueryClientProvider>
    );
    await limits;
  });
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Open in the comic viewer",
      }).disabled
    ).toBe(false)
  );
};

const getCard = (name: string) => screen.getByRole("article", { name });

const getReferences = () =>
  ["cover.png", "wide.png", "Blank page", "last.png", "first.png"].map((name) =>
    getCard(name)
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent)
      .join("")
  );

const getCounts = () => screen.getByText(/^\d+ images? ·/u).textContent;

const getImagePositions = () =>
  screen
    .getAllByRole("article")
    .map((card) => within(card).queryByText(/^Image \d+$/u)?.textContent);

const openSettings = (name: string) => {
  fireEvent.click(
    screen.getByRole("button", { name: `Page settings for ${name}` })
  );
  const dialog = within(screen.getByRole("dialog"));
  return {
    dialog,
    next: dialog.getByRole("button", { name: "Next page" }),
    previous: dialog.getByRole("button", { name: "Previous page" }),
    select: (name_: RegExp) =>
      dialog.getByRole<HTMLSelectElement>("combobox", { name: name_ }),
    status: () => dialog.getByRole("status").textContent,
  };
};

const mockBrowser = () => {
  // jsdom implements the open attribute without the native dialog methods.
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
  vi.mocked(getBuildThumbnail).mockImplementation((file) => {
    const size = file.name.startsWith("wide")
      ? { height: 60, width: 120 }
      : { height: 80, width: 60 };
    return Promise.resolve({
      dimensions: { oriented: size, original: size },
      oriented: null,
      original: null,
    });
  });
};

const cleanUp = () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
};

describe("build page editing", () => {
  beforeEach(async () => {
    mockBrowser();
    await renderForm({
      buildAssets: [
        asset("cover"),
        asset("wide"),
        { id: "blank", options: {} },
        asset("last"),
        asset("first"),
      ],
      chapters: [{ assetId: "last", id: "chapter", title: "終章" }],
    });
  });

  afterEach(cleanUp);

  it("names source images and EPUB pages, and keeps a chapter on its image", async () => {
    const summary = screen.getByText("Chapters and table of contents");
    const target = () =>
      within(summary.closest("details") as HTMLDetailsElement)
        .getByRole("listitem")
        .querySelector("span")?.textContent;

    expect(getReferences()).toStrictEqual([
      "Image 1EPUB page 1Cover",
      "Image 2EPUB pages 2–3",
      "EPUB page 4",
      "Image 3EPUB page 5Chapter: 終章",
      "Image 4EPUB page 6",
    ]);
    expect(target()).toBe("Image 3 · last.png · EPUB page 5");

    // The blank stays third, and the images become cover, first, last, wide.
    await act(() =>
      fireEvent.click(screen.getByRole("button", { name: "Sort by name" }))
    );

    expect(getReferences()).toStrictEqual([
      "Image 1EPUB page 1Cover",
      "Image 4EPUB pages 5–6",
      "EPUB page 3",
      "Image 3EPUB page 4Chapter: 終章",
      "Image 2EPUB page 2",
    ]);
    expect(target()).toBe("Image 3 · last.png · EPUB page 4");
  });

  it.each([
    ["cover image", "cover.png"],
    ["start image for chapter 1", "last.png"],
  ])("moves from the %s control to its page", (control, name) => {
    fireEvent.click(screen.getByText("Chapters and table of contents"));
    fireEvent.click(
      screen.getByRole("button", { name: `Show in page list: ${control}` })
    );

    expect(document.activeElement).toBe(getCard(name));
  });

  it("moves through every page without closing the dialog", () => {
    const { dialog, next, previous, status } = openSettings("cover.png");
    const visited = [status()];
    // One more than there are pages, which has to stay on the last one.
    for (let step = 0; step < 5; step += 1) {
      fireEvent.click(next);
      visited.push(status());
    }
    fireEvent.click(previous);
    visited.push(status());

    expect(visited).toStrictEqual([
      "cover.pngImage 1 of 4 · EPUB page 1",
      "wide.pngImage 2 of 4 · EPUB pages 2–3",
      "Blank pageEPUB page 4",
      "last.pngImage 3 of 4 · EPUB page 5",
      "first.pngImage 4 of 4 · EPUB page 6",
      "first.pngImage 4 of 4 · EPUB page 6",
      "last.pngImage 3 of 4 · EPUB page 5",
    ]);
    expect(dialog.getByText("Chapter: 終章")).toBeDefined();

    fireEvent.click(dialog.getByRole("button", { name: "Close" }));

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Page settings for last.png" })
    );
  });

  it("explains the settings the cover does not use", () => {
    const { dialog, previous } = openSettings("cover.png");

    expect(
      dialog.getByText(/^The cover is always one centered page/u)
    ).toBeDefined();
    expect(
      dialog
        .getAllByRole("combobox")
        .map((control) => control.getAttribute("aria-label"))
    ).toStrictEqual(["Rotation for cover.png"]);
    expect(previous.getAttribute("aria-disabled")).toBe("true");
  });

  it("tells inherited settings from overrides and resets them", () => {
    const { dialog, select, status } = openSettings("wide.png");
    const readControl = (name: RegExp) => {
      const control = select(name);
      const id = control.getAttribute("aria-describedby") ?? "";
      return {
        disabled: control.disabled,
        text: document.querySelector(`#${CSS.escape(id)}`)?.textContent,
      };
    };
    const read = () => ({
      page: status(),
      placement: readControl(/^Page placement/u),
      split: readControl(/^Split setting/u),
    });
    const inherited = {
      page: "wide.pngImage 2 of 4 · EPUB pages 2–3",
      placement: {
        disabled: true,
        text: "A split image fills both facing pages. To choose a placement, set Split to “Keep intact”.",
      },
      split: {
        disabled: false,
        text: "Book setting: Split landscape images automaticallyResult: two EPUB pages",
      },
    };

    expect(read()).toStrictEqual(inherited);

    fireEvent.change(select(/^Split setting/u), {
      target: { value: "keep" },
    });

    expect(read()).toStrictEqual({
      page: "wide.pngImage 2 of 4 · EPUB page 2",
      placement: {
        disabled: false,
        text: "Automatic from the book settings: Center",
      },
      split: {
        disabled: false,
        text: "Set for this pageResult: one EPUB page",
      },
    });

    fireEvent.click(dialog.getByRole("button", { name: "Reset Split" }));

    expect(read()).toStrictEqual(inherited);
    expect(document.activeElement).toBe(select(/^Split setting/u));
  });

  it("submits the overrides made on consecutive pages with their chapter", async () => {
    const { dialog, next, select } = openSettings("wide.png");
    fireEvent.change(select(/^Split setting/u), {
      target: { value: "keep" },
    });
    fireEvent.click(next);
    fireEvent.click(next);
    fireEvent.change(select(/^Page placement/u), {
      target: { value: "right" },
    });
    fireEvent.click(next);
    fireEvent.change(select(/^Rotation/u), { target: { value: "90" } });
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));

    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { code: "build_failed", message: "Test" },
          { status: 400 }
        )
      );
    vi.stubGlobal("fetch", fetcher);
    await act(() =>
      fireEvent.click(
        screen.getByRole("button", { name: "Generate and download EPUB" })
      )
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const body = fetcher.mock.calls[0]?.[1]?.body as FormData;

    expect({
      blanks: JSON.parse(String(body.get("blank_pages"))),
      chapters: JSON.parse(String(body.get("chapters"))),
      options: JSON.parse(String(body.get("image_options"))),
    }).toStrictEqual({
      blanks: [{ before_image: 2 }],
      chapters: [{ depth: 0, imageIndex: 2, title: "終章" }],
      options: [
        {},
        { split: "keep" },
        { placement: "right" },
        { rotation: 90 },
      ],
    });
    expect(getReferences().at(-1)).toBe("Image 4EPUB pages 5–6Custom settings");
  });
});

describe("build page list", () => {
  beforeEach(mockBrowser);

  afterEach(cleanUp);

  it("counts images, blank pages, split images and EPUB pages of a mixed book", async () => {
    await renderForm({
      buildAssets: [
        asset("1"),
        asset("2"),
        asset("wide-3"),
        asset("4"),
        asset("5"),
        asset("wide-6", { split: "keep" }),
        asset("7"),
        asset("8"),
      ],
    });

    expect(getCounts()).toBe("8 images · 1 image split in two · 9 EPUB pages");

    const { dialog } = openSettings("2.png");
    await act(() =>
      fireEvent.click(
        dialog.getByRole("button", { name: "Insert blank page after 2.png" })
      )
    );

    expect(getCounts()).toBe(
      "8 images · 1 blank page · 1 image split in two · 10 EPUB pages"
    );
    // A blank page leaves the numbers of the images as they are.
    expect(getImagePositions()).toStrictEqual([
      "Image 1",
      "Image 2",
      undefined,
      "Image 3",
      "Image 4",
      "Image 5",
      "Image 6",
      "Image 7",
      "Image 8",
    ]);
    expect(document.activeElement).toBe(getCard("Blank page"));

    // Without the override the image follows the book setting again.
    const wide = openSettings("wide-6.png");
    fireEvent.click(wide.dialog.getByRole("button", { name: "Reset Split" }));

    expect(getCounts()).toBe(
      "8 images · 1 blank page · 2 images split in two · 11 EPUB pages"
    );
  });

  it("keeps the modification date in the page settings", async () => {
    await renderForm({ buildAssets: [asset("1")] });

    expect(screen.queryByText(/^Modified:/u)).toBeNull();

    const { dialog } = openSettings("1.png");

    expect(dialog.getByText(/^Modified:/u)).toBeDefined();
  });

  it("goes to a page of a long list", async () => {
    await renderForm({
      buildAssets: [
        ...Array.from({ length: 60 }, (_, index) => asset(`${index + 1}`)),
        { id: "blank", options: {} },
      ],
    });
    const select = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Page to go to",
    });
    const go = (label: string) => {
      const { value } = within(select).getByRole<HTMLOptionElement>("option", {
        name: label,
      });
      fireEvent.change(select, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Go to page" }));
    };

    go("Image 57 · 57.png · EPUB page 57");

    expect(document.activeElement).toBe(getCard("57.png"));

    go("Blank page · EPUB page 61");

    expect(document.activeElement).toBe(getCard("Blank page"));

    // Once the page is gone, the control falls back to the first one.
    fireEvent.click(screen.getByRole("button", { name: "Remove blank page" }));

    expect(select.selectedOptions[0]?.text).toBe(
      "Image 1 · 1.png · EPUB page 1"
    );
  });
});
