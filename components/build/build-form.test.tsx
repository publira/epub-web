// @vitest-environment jsdom
import { File as NodeFile } from "node:buffer";
import { setTimeout } from "node:timers/promises";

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
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { createBuildAsset } from "#lib/build";
import type { BuildImport } from "#lib/build-draft";
import { getEmptyBuildValues } from "#lib/build-draft";
import { buildPresetsKey } from "#lib/build-presets";
import type { BuildSettings } from "#lib/build-settings";
import { getBuildThumbnail } from "#lib/build-thumbnail";
import type { AppConfig } from "#lib/config";
import { createDrafts } from "#lib/editor-drafts";
import type { Drafts } from "#lib/editor-drafts";
import { AppConfigContext } from "#lib/hooks";
import { localeCookieName } from "#lib/i18n";
import type { Locale } from "#locales";

import { EditorStateProvider } from "../editor/editor-state";
import { BuildForm } from "./build-form";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

vi.mock(import("#lib/build-thumbnail"), async (importOriginal) => ({
  ...(await importOriginal()),
  getBuildThumbnail: vi
    .fn<typeof getBuildThumbnail>()
    .mockRejectedValue(new Error("Image decoding unavailable in jsdom")),
}));

const config: AppConfig = {
  directUploads: false,
  maxAssetBytes: 0,
  maxImageLongEdge: 0,
  maxImagePixels: 0,
  maxPages: 0,
  maxUploadMB: 0,
  requestTimeoutMs: 0,
  supportedLanguages: ["ja", "en"],
};

// A language switch navigates to another app/[locale] segment, which mounts
// the form again under the same editor state.
const buildFormTree = (
  locale: Locale,
  limits: Promise<AppConfig>,
  drafts: Drafts
) => (
  <QueryClientProvider client={queryClient}>
    <EditorStateProvider drafts={drafts}>
      <AppConfigContext value={limits}>
        <TestIntlProvider locale={locale}>
          <BuildForm key={locale} />
        </TestIntlProvider>
      </AppConfigContext>
    </EditorStateProvider>
  </QueryClientProvider>
);

const queryClient = new QueryClient();

const getLanguageSelect = () =>
  screen.getByRole("combobox", {
    name: /^(?:Language|言語)$/u,
  }) as HTMLSelectElement;

const renderBuildForm = async (
  initialLocale: Locale,
  supportedLanguages = config.supportedLanguages,
  overrides: Partial<AppConfig> = {}
) => {
  const drafts = createDrafts();
  const limits = Promise.resolve({
    ...config,
    ...overrides,
    supportedLanguages,
  });
  // The limits arrive inside act, so the parts waiting for them render.
  const { rerender } = await act(async () => {
    const result = render(buildFormTree(initialLocale, limits, drafts));
    await limits;
    return result;
  });

  return async (locale: Locale) => {
    await act(async () => {
      rerender(buildFormTree(locale, limits, drafts));
      await limits;
    });
  };
};

const getImagePicker = () =>
  document.querySelector<HTMLInputElement>(
    "input[type=file][accept^=image]"
  ) as HTMLInputElement;

const getEpubLanguage = () => getLanguageSelect().value;

const openDisclosure = (label: string) => {
  const summary = screen.getByText(label, { selector: "summary" });
  fireEvent.click(summary);
  return within(summary.parentElement as HTMLDetailsElement);
};

const openPageSettings = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: label }));
  return within(screen.getByRole("dialog"));
};

const closePageSettings = (label = "Close") =>
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: label,
    })
  );

const insertBlankAfter = (name: string) => {
  const settings = openPageSettings(`Page settings for ${name}`);
  return act(() =>
    fireEvent.click(
      settings.getByRole("button", { name: `Insert blank page after ${name}` })
    )
  );
};

const addImages = (...names: string[]) =>
  act(() =>
    fireEvent.change(getImagePicker(), {
      target: {
        files: names.map(
          (name) => new File([name], name, { type: "image/png" })
        ),
      },
    })
  );

const removeImage = (name: string) =>
  act(() =>
    fireEvent.click(
      screen.getByRole("button", {
        name: `Remove ${name} from the selection`,
      })
    )
  );

const chooseCover = (option: string) => {
  const select = screen.getByRole("combobox", { name: "Cover image" });
  const { value } = within(select).getByRole<HTMLOptionElement>("option", {
    name: option,
  });
  fireEvent.change(select, { target: { value } });
};

const getCover = () => ({
  enabled: screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Mark an image as the cover",
  }).checked,
  image: screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Cover image",
  }).selectedOptions[0]?.text,
});

describe("build form EPUB language", () => {
  beforeEach(() => {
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
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
  });

  it("keeps distinct feedback for invalid picker files and card drops", async () => {
    await renderBuildForm("en");
    const picker = getImagePicker();
    const submit = screen.getByRole<HTMLButtonElement>("button", {
      name: "Generate and download EPUB",
    });
    const files = [new File(["text"], "notes.txt", { type: "text/plain" })];

    fireEvent.change(picker, { target: { files } });

    expect(
      screen.getByText("Please select image, ZIP, or CBZ files.")
    ).toBeDefined();
    expect(submit.disabled).toBe(false);

    if (!picker.form) {
      throw new Error("Expected the image picker to have a form");
    }
    fireEvent.drop(picker.form, { dataTransfer: { files } });

    expect(
      screen.getByText("Drop image, ZIP, or CBZ files here, or a folder.")
    ).toBeDefined();
    expect(submit.disabled).toBe(true);
  });

  it("keeps the page list and its submission when an addition exceeds a limit", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    await renderBuildForm("en", undefined, {
      maxAssetBytes: 1024 * 1024,
      maxPages: 2,
    });
    const pageLimit = "A book can have up to 2 pages.";
    const assetLimit = "Each image can be up to 1.0 MiB.";
    const getState = () => ({
      blankPages: screen.queryAllByRole("button", { name: "Remove blank page" })
        .length,
      disabled: screen.getByRole<HTMLButtonElement>("button", {
        name: "Generate and download EPUB",
      }).disabled,
      errors: [pageLimit, assetLimit].filter((text) =>
        screen.queryByText(text)
      ),
      selected: screen.getByText(/^Selected:/u).textContent,
    });
    const large = new File(["1"], "large.png", { type: "image/png" });
    Object.defineProperty(large, "size", { value: 2 * 1024 * 1024 });

    await addImages("1.png");
    await act(() =>
      fireEvent.change(getImagePicker(), { target: { files: [large] } })
    );
    const unchanged = { blankPages: 0, disabled: false };

    expect(getState()).toStrictEqual({
      ...unchanged,
      errors: [assetLimit],
      selected: "Selected: 1 file",
    });

    await addImages("2.png");
    await addImages("3.png");
    const full = {
      ...unchanged,
      errors: [pageLimit],
      selected: "Selected: 2 files",
    };

    expect(getState()).toStrictEqual(full);

    // Removing a page clears the message, so the blank page brings it back.
    await removeImage("2.png");
    await addImages("2.png");

    expect(getState()).toStrictEqual({ ...full, errors: [] });

    await insertBlankAfter("1.png");

    expect(getState()).toStrictEqual(full);
    // The dialog is out of the way of the message.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Page settings for 1.png" })
    );
  });

  it("announces a keyboard drag and cancellation for a blank page", async () => {
    await renderBuildForm("en");
    const image = new File(["page"], "page.png", { type: "image/png" });
    await act(() =>
      fireEvent.change(getImagePicker(), { target: { files: [image] } })
    );
    await insertBlankAfter("page.png");

    const handle = screen.getByRole("button", {
      name: "Change the order of Blank page",
    });
    const imageHandle = screen.getByRole("button", {
      name: "Change the order of page.png",
    });
    vi.spyOn(
      imageHandle.closest("article") as HTMLElement,
      "getBoundingClientRect"
    ).mockReturnValue(new DOMRect(140, 0, 128, 128));
    vi.spyOn(
      handle.closest("article") as HTMLElement,
      "getBoundingClientRect"
    ).mockReturnValue(new DOMRect(0, 0, 128, 128));

    expect(
      screen
        .getAllByText(/^Press Space or Enter to pick up an item/u)
        .map(({ id }) => id)
    ).toContain(handle.getAttribute("aria-describedby"));

    await act(async () => {
      fireEvent.keyDown(handle, { code: "Space" });
      await setTimeout(0);
    });

    expect(
      screen.getByText("Dragging Blank page. Position 2 of 2.")
    ).toBeDefined();

    await act(() => fireEvent.keyDown(handle, { code: "Escape" }));

    expect(
      screen.getByText("Reordering canceled for Blank page.")
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Remove blank page" })
    ).toBeDefined();
  });

  it("defaults to the interface language and follows a later switch", async () => {
    const switchLocale = await renderBuildForm("en");
    openDisclosure("Publication details");

    expect(getEpubLanguage()).toBe("en");
    expect(
      within(screen.getByRole("combobox", { name: "Language" })).getByRole(
        "option",
        { name: "Japanese" }
      )
    ).toBeDefined();

    await switchLocale("ja");
    openDisclosure("書誌情報");

    expect(getEpubLanguage()).toBe("ja");
    expect(
      within(screen.getByRole("combobox", { name: "言語" })).getByRole(
        "option",
        { name: "日本語" }
      )
    ).toBeDefined();
  });

  it("localizes the untitled placeholder when the interface language changes", async () => {
    const switchLocale = await renderBuildForm("en");

    expect(screen.getByPlaceholderText("Untitled")).toBeDefined();

    await switchLocale("ja");

    expect(screen.getByPlaceholderText("無題")).toBeDefined();
  });

  it("defaults to the first supported language when the interface language is not offered", async () => {
    await renderBuildForm("en", ["ja", "fr"]);
    openDisclosure("Publication details");

    expect(getEpubLanguage()).toBe("ja");
  });

  it("keeps a language the user picked when the interface language changes", async () => {
    const switchLocale = await renderBuildForm("en");
    openDisclosure("Publication details");

    fireEvent.change(getLanguageSelect(), {
      target: { value: "ja" },
    });
    await switchLocale("ja");
    await switchLocale("en");
    openDisclosure("Publication details");

    expect(getEpubLanguage()).toBe("ja");
  });

  it("shows the form before the limits arrive", () => {
    render(
      buildFormTree(
        "en",
        // oxlint-disable-next-line promise/avoid-new -- A promise that never settles stands for limits still on the way.
        new Promise<AppConfig>(() => {}),
        createDrafts()
      )
    );

    expect(screen.getByRole("textbox", { name: /^Title/u })).toBeDefined();
    expect(getLanguageSelect().disabled).toBe(true);
    expect(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    ).toBeDefined();
  });

  it("shows the storage-disabled notice before enabling the picker", async () => {
    const limits = Promise.withResolvers<AppConfig>();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const fetcher = vi.spyOn(globalThis, "fetch");
    await act(() => {
      render(buildFormTree("en", limits.promise, createDrafts()));
    });

    const file = new File(["1"], "1.png", { type: "image/png" });

    expect(getImagePicker().disabled).toBe(true);

    fireEvent.change(getImagePicker(), { target: { files: [file] } });
    await act(async () => {
      limits.resolve(config);
      await limits.promise;
    });

    expect(screen.getByText("Selected: 0 files")).toBeDefined();

    const notice = await screen.findByText(/^Files are sent when you submit/u);

    expect({
      describedBy: getImagePicker().getAttribute("aria-describedby"),
      disabled: getImagePicker().disabled,
    }).toStrictEqual({ describedBy: notice.id, disabled: false });

    await act(() =>
      fireEvent.change(getImagePicker(), { target: { files: [file] } })
    );

    expect(screen.getByText("Selected: 1 file")).toBeDefined();
    expect({
      requests: fetcher.mock.calls,
      discard: screen.queryByRole("button", {
        name: "Discard project and delete files",
      }),
    }).toStrictEqual({ requests: [], discard: null });
  });

  it("stays busy across a language switch while its request runs", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const request = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch").mockReturnValue(request.promise);
    const switchLocale = await renderBuildForm("en");

    fireEvent.change(
      document.querySelector(
        "input[type=file][accept^=image]"
      ) as HTMLInputElement,
      {
        target: { files: [new File(["1"], "1.png", { type: "image/png" })] },
      }
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    );
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledOnce();
    });
    await switchLocale("ja");

    expect(
      (screen.getByRole("textbox", { name: /^タイトル/u }) as HTMLInputElement)
        .disabled
    ).toBe(true);
  });

  it("uploads during editing and downloads the signed EPUB after all files confirm", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const start = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const downloadUrl = "http://127.0.0.1:9615/book.epub?signature=test";
    const download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function download(this: HTMLAnchorElement) {
        expect({ href: this.href, filename: this.download }).toStrictEqual({
          href: downloadUrl,
          filename: "My book.epub",
        });
      });

    class StorageRequest extends EventTarget {
      readonly upload = new EventTarget();
      open = vi.fn<() => void>();
      abort = vi.fn<() => void>();
      send() {
        start.resolve(undefined);
        void finish.promise.then(() =>
          this.dispatchEvent(new Event("loadend"))
        );
      }
    }
    vi.stubGlobal("XMLHttpRequest", StorageRequest);
    const signed: string[] = [];
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const body = JSON.parse(String(init?.body)) as {
          assets: string[];
          files: { id: string }[];
        };
        switch (input) {
          case "/api/v1/uploads": {
            signed.push(...body.files.map(({ id }) => id));
            return Promise.resolve(
              Response.json(signed.map((id) => ({ id, url: downloadUrl })))
            );
          }
          case "/api/v1/uploads/confirm": {
            return Promise.resolve(Response.json(body.assets));
          }
          case "/api/v1/uploads/discard": {
            return Promise.resolve(new Response(null, { status: 204 }));
          }
          case "/api/build": {
            return Promise.resolve(
              Response.json({
                filename: "My book.epub",
                size: 12_288,
                url: downloadUrl,
              })
            );
          }
          default: {
            throw new Error("Unexpected request.");
          }
        }
      });

    const limits = Promise.resolve({ ...config, directUploads: true });
    await act(async () => {
      render(buildFormTree("en", limits, createDrafts()));
      await limits;
    });
    const picker = document.querySelector("input[type=file][accept^=image]");
    const notice = screen.getByText(
      /^Choosing or dropping files starts uploading/u
    );

    expect(picker?.getAttribute("aria-describedby")).toBe(notice.id);

    fireEvent.change(picker as HTMLInputElement, {
      target: {
        files: [
          new File(["a"], "a.png", { lastModified: 2, type: "image/png" }),
          new File(["b"], "b.png", { lastModified: 1, type: "image/png" }),
        ],
      },
    });
    await start.promise;
    await screen.findByRole("progressbar", {
      name: "Upload progress for a.png",
    });
    screen.getByRole("progressbar", { name: "Upload progress for b.png" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Title/u }), {
      target: { value: "My book" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /cover/iu }));
    openDisclosure("Layout and image settings");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Landscape images" }),
      {
        target: { value: "keep" },
      }
    );
    const firstPage = openPageSettings("Page settings for a.png");
    fireEvent.change(
      firstPage.getByRole("combobox", { name: "Split setting for a.png" }),
      {
        target: { value: "split" },
      }
    );
    closePageSettings();
    const secondPage = openPageSettings("Page settings for b.png");
    fireEvent.change(
      secondPage.getByRole("combobox", { name: "Page placement for b.png" }),
      {
        target: { value: "center" },
      }
    );
    closePageSettings();
    fireEvent.click(screen.getByRole("button", { name: /sort by date/iu }));
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    );

    expect(fetcher.mock.calls.map(([input]) => input)).toStrictEqual([
      "/api/v1/uploads",
    ]);

    await act(async () => {
      finish.resolve(undefined);
      await finish.promise;
    });
    await screen.findByText("Downloaded the EPUB (12.0 KiB).");
    const requests = fetcher.mock.calls.map(([input]) => input);
    const firstBuild = JSON.parse(String(fetcher.mock.lastCall?.[1]?.body)) as {
      project: string;
    };

    expect({
      requests,
      firstBuild,
      progress: screen.queryByRole("progressbar"),
    }).toStrictEqual({
      progress: null,
      requests: ["/api/v1/uploads", "/api/v1/uploads/confirm", "/api/build"],
      firstBuild: {
        assets: signed.toReversed(),
        authors: [],
        cover: false,
        direction: "rtl",
        image_options: [{ placement: "center" }, { split: "split" }],
        language: "en",
        layout: "pre-paginated",
        project: expect.any(String),
        split_policy: "keep",
        spread: "right",
        title: "My book",
        viewport: "auto",
      },
    });

    fireEvent.change(
      screen.getByRole("combobox", {
        name: "Image resolution and compression",
      }),
      { target: { value: "lightweight" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    );
    await waitFor(() => {
      expect(download).toHaveBeenCalledTimes(2);
    });

    expect({
      requests: fetcher.mock.calls.map(([input]) => input),
      secondBuild: JSON.parse(
        String(fetcher.mock.lastCall?.[1]?.body)
      ) as unknown,
    }).toStrictEqual({
      requests: [...requests, "/api/build"],
      secondBuild: {
        ...firstBuild,
        image_format: "auto",
        image_preset: "lightweight",
      },
    });

    const discard = screen.getByRole("button", {
      name: "Discard project and delete files",
    });
    await act(() => fireEvent.click(discard));

    expect({
      path: fetcher.mock.lastCall?.[0],
      body: JSON.parse(String(fetcher.mock.lastCall?.[1]?.body)) as unknown,
    }).toStrictEqual({
      path: "/api/v1/uploads/discard",
      body: {
        assets: [],
        project: firstBuild.project,
      },
    });
  });

  it("keeps profile checking separate from opt-in image changes and localizes findings", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockReturnValue();
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Blob(["epub"]), {
        headers: {
          "X-EPUB-Build-Profile": JSON.stringify({
            findings: [
              {
                code: "imageName",
                count: 1,
                path: "item/image/p-001.gif",
                severity: "error",
              },
            ],
            profile: "ebpaj",
          }),
        },
      })
    );
    const switchLocale = await renderBuildForm("en");
    openDisclosure("Layout and image settings");
    const profile = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Publication profile",
    });

    expect({
      options: [...profile.options].map(({ value }) => value),
      selected: profile.value,
    }).toStrictEqual({
      options: ["none", "ebpaj", "kadokawa", "kindle"],
      selected: "none",
    });

    fireEvent.change(profile, { target: { value: "ebpaj" } });
    const preset = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Image resolution and compression",
    });

    expect(preset.value).toBe("original");

    fireEvent.click(
      screen.getByRole("button", { name: "Use Standard JPEG settings" })
    );
    const format = await screen.findByRole<HTMLSelectElement>("combobox", {
      name: "Output format",
    });

    expect({ format: format.value, preset: preset.value }).toStrictEqual({
      format: "jpeg",
      preset: "standard",
    });

    fireEvent.change(preset, { target: { value: "original" } });

    fireEvent.change(
      document.querySelector(
        "input[type=file][accept^=image]"
      ) as HTMLInputElement,
      {
        target: {
          files: [new File(["gif"], "page.gif", { type: "image/gif" })],
        },
      }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    );
    await screen.findByRole("heading", {
      name: "EBPAJ checks on the last build",
    });
    const sent = fetcher.mock.lastCall?.[1]?.body as FormData;

    expect({
      profile: sent.get("profile"),
      preset: sent.get("image_preset"),
    }).toStrictEqual({
      preset: null,
      profile: "ebpaj",
    });

    screen.getByText(/does not meet the selected profile/u);

    await switchLocale("ja");
    openDisclosure("レイアウトと画像の設定");
    screen.getByRole("heading", {
      name: "直近に生成した EPUB の EBPAJ チェック",
    });

    expect(
      screen.getByRole<HTMLSelectElement>("combobox", {
        name: "出版プロファイル",
      }).value
    ).toBe("ebpaj");
  });

  it("validates custom quality settings against deployment limits", async () => {
    const limits = Promise.resolve({ ...config, maxImageLongEdge: 750 });
    await act(async () => {
      render(buildFormTree("en", limits, createDrafts()));
      await limits;
    });
    openDisclosure("Layout and image settings");
    const preset = screen.getByRole("combobox", {
      name: "Image resolution and compression",
    });
    fireEvent.change(preset, { target: { value: "high" } });

    expect(
      screen.getByText("Up to 750 px on the long edge, JPEG quality 92.")
    ).toBeDefined();

    fireEvent.change(preset, { target: { value: "custom" } });
    const edge = screen.getByRole("textbox", {
      name: "Maximum long edge (px)",
    });
    const quality = screen.getByRole("textbox", { name: "JPEG quality" });

    expect([
      (edge as HTMLInputElement).value,
      (quality as HTMLInputElement).value,
    ]).toStrictEqual(["750", "82"]);

    fireEvent.change(edge, { target: { value: "751" } });
    const tooLong = edge.getAttribute("aria-invalid");
    fireEvent.change(edge, { target: { value: "500" } });

    expect([tooLong, edge.getAttribute("aria-invalid")]).toStrictEqual([
      "true",
      "false",
    ]);

    fireEvent.change(quality, { target: { value: "101" } });

    expect(quality.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(screen.getByRole("combobox", { name: "Output format" }), {
      target: { value: "png" },
    });

    expect({
      invalid: quality.getAttribute("aria-invalid"),
      disabled: (quality as HTMLInputElement).disabled,
    }).toStrictEqual({ invalid: "false", disabled: true });
  });

  it("keeps page edits through a locale switch and submits only original image files", async () => {
    const switchLocale = await renderBuildForm("en");
    const first = new File(["first"], "first.png", { type: "image/png" });
    const second = new File(["second"], "second.png", { type: "image/png" });
    await act(() =>
      fireEvent.change(getImagePicker(), { target: { files: [first, second] } })
    );

    expect(
      screen.queryByRole("combobox", { name: "Rotation for first.png" })
    ).toBeNull();

    const firstPage = openPageSettings("Page settings for first.png");
    fireEvent.change(
      firstPage.getByRole("combobox", { name: "Rotation for first.png" }),
      {
        target: { value: "270" },
      }
    );
    closePageSettings();
    await insertBlankAfter("first.png");
    const blankPage = openPageSettings("Page settings for Blank page");
    fireEvent.change(
      blankPage.getByRole("combobox", {
        name: "Page placement for Blank page",
      }),
      {
        target: { value: "left" },
      }
    );
    fireEvent.input(
      blankPage.getByLabelText("Background color for Blank page"),
      {
        target: { value: "#336699" },
      }
    );
    closePageSettings();

    await switchLocale("ja");

    expect(screen.getByRole("article", { name: "空白ページ" })).toBeDefined();

    await switchLocale("en");
    const restoredPage = openPageSettings("Page settings for first.png");

    expect(
      restoredPage.getByRole<HTMLSelectElement>("combobox", {
        name: "Rotation for first.png",
      }).value
    ).toBe("270");

    closePageSettings();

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
      files: body.getAll("images"),
      options: JSON.parse(String(body.get("image_options"))),
    }).toStrictEqual({
      blanks: [{ before_image: 1, placement: "left", background: "#336699" }],
      files: [first, second],
      options: [{ rotation: 270 }, {}],
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove blank page" }));

    expect(screen.queryByRole("article", { name: "Blank page" })).toBeNull();
  });

  it("keeps the same input focused when an earlier metadata row is removed", async () => {
    await renderBuildForm("en");
    const details = openDisclosure("Publication details");
    const add = details.getByRole("button", {
      name: "Add entry for Publishers",
    });
    fireEvent.click(add);
    fireEvent.click(add);

    const second = details.getByRole("textbox", {
      name: "Publishers, entry 2",
    });
    second.focus();
    fireEvent.click(
      details.getByRole("button", { name: "Remove Publishers, entry 1" })
    );

    expect(details.getByRole("textbox", { name: "Publishers, entry 1" })).toBe(
      second
    );
    expect(document.activeElement).toBe(second);
  });

  it("keeps draft metadata until the import is applied and allows explicit identifier reuse", async () => {
    const drafts = createDrafts();
    const limits = Promise.resolve(config);
    const cover = new File(["cover"], "cover.png", { type: "image/png" });
    const body = new File(["body"], "body.png", { type: "image/png" });
    const source: BuildImport = {
      chapters: [
        { assetId: "body", id: "opening", title: "序章" },
        {
          assetId: "cover",
          id: "cover-note",
          parentId: "opening",
          title: "Cover note",
        },
      ],
      coverAssetId: "cover",
      direction: "ltr",
      metadata: {
        creators: [{ fileAs: "ちょしゃ", name: "著者" }, { name: "Béatrice" }],
        descriptions: ["本文の説明"],
        identifier: "urn:isbn:9781234567890",
        language: "zh-Hant",
        layout: "pre-paginated",
        title: "書名",
      },
      viewport: {
        height: "140",
        mode: "manual",
        normalizeRaster: false,
        width: "100",
      },
    };
    drafts.set("build.values", {
      ...getEmptyBuildValues(),
      buildAssets: [
        {
          file: body,
          id: "body",
          options: { placement: "left", split: "keep" },
        },
        { file: cover, id: "cover", options: { split: "keep" } },
      ],
      title: "My draft",
    });
    drafts.set("build.import", source);
    await act(async () => {
      render(buildFormTree("en", limits, drafts));
      await limits;
    });
    const title = screen.getByRole("textbox", {
      name: "Title",
    }) as HTMLInputElement;
    const before = title.value;
    fireEvent.click(
      screen.getByRole("button", { name: "Keep draft settings" })
    );

    expect([before, title.value]).toStrictEqual(["My draft", "My draft"]);

    await act(() => drafts.set("build.import", source));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Apply imported metadata and settings",
      })
    );
    const coverImage = screen.getByRole("combobox", {
      name: "Cover image",
    }) as HTMLSelectElement;

    expect({
      cover: coverImage.value,
      identifier: screen.queryByRole("textbox", {
        name: "Publication identifier",
      }),
      language: getLanguageSelect().value,
      title: title.value,
    }).toStrictEqual({
      cover: "cover",
      identifier: null,
      language: "zh-Hant",
      title: "書名",
    });

    fireEvent.change(
      screen.getByRole("combobox", { name: "Publication identity" }),
      {
        target: { value: "reuse" },
      }
    );
    const identifier = screen.getByRole("textbox", {
      name: "Publication identifier",
    });

    expect((identifier as HTMLInputElement).value).toBe(
      "urn:isbn:9781234567890"
    );

    fireEvent.change(identifier, {
      target: { value: "urn:isbn:9780000000000" },
    });

    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Blob(["epub"])));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const data = fetcher.mock.lastCall?.[1]?.body as FormData;

    expect({
      chapters: JSON.parse(String(data.get("chapters"))) as unknown,
      coverIndex: data.get("cover_index"),
      language: data.get("language"),
      metadata: JSON.parse(String(data.get("metadata"))) as unknown,
      pages: JSON.parse(String(data.get("image_options"))) as unknown,
    }).toStrictEqual({
      chapters: [
        { depth: 0, imageIndex: 0, title: "序章" },
        { depth: 1, imageIndex: 1, title: "Cover note" },
      ],
      coverIndex: "1",
      language: "zh-Hant",
      metadata: {
        creators: [{ fileAs: "ちょしゃ", name: "著者" }, { name: "Béatrice" }],
        descriptions: ["本文の説明"],
        identifier: "urn:isbn:9780000000000",
      },
      pages: [{ placement: "left", split: "keep" }, { split: "keep" }],
    });
  });

  it("previews chapters after nesting, sorting, and removing their start images", async () => {
    const drafts = createDrafts();
    const limits = Promise.resolve(config);
    drafts.set("build.values", {
      ...getEmptyBuildValues(),
      buildAssets: ["z", "a", "b"].map((id) => ({
        file: new File([id], `${id}.png`, { type: "image/png" }),
        id,
        options: {},
      })),
    });
    await act(async () => {
      render(buildFormTree("en", limits, drafts));
      await limits;
    });
    const summary = await screen.findByText("Chapters and table of contents");
    fireEvent.click(summary);
    const controls = within(summary.closest("details") as HTMLDetailsElement);
    const add = () =>
      fireEvent.click(controls.getByRole("button", { name: "Add chapter" }));
    const title = (entry: number, value: string) =>
      fireEvent.change(
        controls.getByRole("textbox", { name: `Title for chapter ${entry}` }),
        {
          target: { value },
        }
      );
    add();
    title(1, "序章");
    add();
    title(2, "آخر فصل");
    // Blank markers stay editable and are omitted from the preview.
    add();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Nest chapter 2 under the previous chapter",
      })
    );
    const preview = () =>
      controls.getByText("Table of contents preview")
        .nextElementSibling as HTMLElement;

    expect(within(preview()).getAllByRole("list")).toHaveLength(1);
    expect(within(preview()).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Sort by name" }));
    const titles = () =>
      [...preview().querySelectorAll("bdi")].map((label) => label.textContent);

    expect(titles()).toStrictEqual(["آخر فصل", "序章"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove a.png from the selection" })
    );

    expect(titles()).toStrictEqual(["序章"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove z.png from the selection" })
    );

    expect(
      screen.getByText("Page numbers will be used for the table of contents.")
    ).toBeDefined();
  });

  it("recalculates viewport dimensions as the cover and image order change", async () => {
    vi.spyOn(URL, "createObjectURL").mockImplementation(
      (file) => `blob:${(file as File).name}` as `blob:${string}`
    );
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    vi.mocked(getBuildThumbnail).mockImplementation((file) => {
      const size = {
        height: 80,
        width: file.name === "01-cover.png" ? 100 : 60,
      };
      const oriented = { height: size.width, width: size.height };
      return Promise.resolve({
        dimensions: { oriented, original: size },
        oriented: null,
        original: null,
      });
    });
    await renderBuildForm("en");
    fireEvent.change(
      document.querySelector(
        "input[type=file][accept^=image]"
      ) as HTMLInputElement,
      {
        target: {
          files: [
            new File(["cover"], "01-cover.png", {
              lastModified: 2,
              type: "image/png",
            }),
            new File(["body"], "02-body.png", {
              lastModified: 1,
              type: "image/png",
            }),
          ],
        },
      }
    );

    await expect(
      screen.findByText("Page size: 60 × 80 px")
    ).resolves.toBeDefined();

    const coverOption = screen.getByRole("checkbox", { name: /cover/iu });
    fireEvent.click(coverOption);

    await expect(
      screen.findByText("Page size: 50 × 80 px")
    ).resolves.toBeDefined();

    fireEvent.click(coverOption);
    fireEvent.click(
      screen.getByRole("button", { name: "Sort by date modified" })
    );

    await expect(
      screen.findByText("Page size: 50 × 80 px")
    ).resolves.toBeDefined();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove 01-cover.png from the selection",
      })
    );

    await expect(
      screen.findByText("Page size: 60 × 80 px")
    ).resolves.toBeDefined();
  });

  it("falls back to the first image when the chosen cover is removed", async () => {
    await renderBuildForm("en");
    await addImages("a.png", "b.png", "c.png", "d.png");
    chooseCover("Image 3 · c.png");
    await removeImage("a.png");

    expect(getCover()).toStrictEqual({
      enabled: true,
      image: "Image 2 · c.png",
    });

    await removeImage("c.png");

    expect(getCover()).toStrictEqual({
      enabled: true,
      image: "First image in the selection",
    });

    chooseCover("Image 2 · d.png");
    await act(() =>
      fireEvent.click(screen.getByRole("button", { name: "Remove all" }))
    );
    await addImages("e.png", "f.png");

    expect(getCover()).toStrictEqual({
      enabled: true,
      image: "First image in the selection",
    });
  });

  it("retains each image's overrides across replacement, reorder and language changes", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const switchLocale = await renderBuildForm("en");
    fireEvent.change(getImagePicker(), {
      target: {
        files: [
          new File(["a"], "01.png", { lastModified: 2, type: "image/png" }),
          new File(["b"], "02.png", { lastModified: 1, type: "image/png" }),
        ],
      },
    });
    fireEvent.click(await screen.findByRole("checkbox", { name: /cover/iu }));
    const firstPage = openPageSettings("Page settings for 01.png");
    fireEvent.change(
      firstPage.getByRole("combobox", { name: "Split setting for 01.png" }),
      {
        target: { value: "keep" },
      }
    );
    fireEvent.change(
      firstPage.getByRole("combobox", { name: "Page placement for 01.png" }),
      {
        target: { value: "left" },
      }
    );
    closePageSettings();
    fireEvent.click(screen.getByRole("button", { name: /sort by date/iu }));
    const reorderedPage = openPageSettings("Page settings for 01.png");
    fireEvent.change(reorderedPage.getByLabelText("Replace 01.png"), {
      target: {
        files: [new File(["new"], "replacement.png", { type: "image/png" })],
      },
    });
    await switchLocale("ja");
    const replacedPage = openPageSettings("replacement.png のページ設定");
    const split = replacedPage.getByRole<HTMLSelectElement>("combobox", {
      name: "replacement.pngの分割設定",
    }).value;
    const placement = replacedPage.getByRole<HTMLSelectElement>("combobox", {
      name: "replacement.pngのページ配置",
    }).value;
    closePageSettings("閉じる");
    const otherPage = openPageSettings("02.png のページ設定");
    const other = otherPage.getByRole<HTMLSelectElement>("combobox", {
      name: "02.pngの分割設定",
    }).value;

    expect([split, placement, other]).toStrictEqual(["keep", "left", "auto"]);
  });

  it("retains custom dimensions and raster normalization across language changes", async () => {
    const switchLocale = await renderBuildForm("en");
    openDisclosure("Layout and image settings");
    const select = screen.getByRole("combobox", {
      name: "Fixed-layout page size",
    });
    fireEvent.change(select, { target: { value: "manual" } });
    const generate = screen.getByRole<HTMLButtonElement>("button", {
      name: "Generate and download EPUB",
    });

    expect(generate.disabled).toBe(true);

    fireEvent.change(screen.getByRole("textbox", { name: "Width (px)" }), {
      target: { value: "801" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Height (px)" }), {
      target: { value: "1200" },
    });
    screen.getByText("Page size: 801 × 1,200 px");

    expect(generate.disabled).toBe(false);

    const raster = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Resize page images for reader compatibility",
    });

    expect(raster.checked).toBe(false);

    fireEvent.click(raster);

    await switchLocale("ja");
    openDisclosure("レイアウトと画像の設定");

    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "幅（px）" }).value
    ).toBe("801");
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "リーダーとの互換性のためにページ画像のサイズを揃える",
      }).checked
    ).toBe(true);
  });

  it("keeps the title entered before a language switch", async () => {
    const switchLocale = await renderBuildForm("en");

    fireEvent.change(screen.getByRole("textbox", { name: /^Title/u }), {
      target: { value: "Draft" },
    });
    await switchLocale("ja");

    expect(
      (screen.getByRole("textbox", { name: /^タイトル/u }) as HTMLInputElement)
        .value
    ).toBe("Draft");
  });
});

const generate = () =>
  act(() =>
    fireEvent.click(
      screen.getByRole("button", { name: "Generate and download EPUB" })
    )
  );

const changeTitle = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
    target: { value },
  });

/** The controls of settings that only an EPUB can keep. */
const countEpubControls = () =>
  [
    screen.queryByText("Publication details"),
    screen.queryByRole("textbox", { name: /author/iu }),
    screen.queryByText("Chapters and table of contents"),
    screen.queryByRole("combobox", { name: "Language" }),
    screen.queryByRole("combobox", { name: "EPUB layout" }),
    screen.queryByRole("combobox", { name: "First spread page" }),
  ].filter(Boolean).length;

describe("build actions", () => {
  const staleEpub =
    "The last file may not include your latest changes. Generate again to update it.";
  const staleError =
    "This error is from the last attempt, before your latest changes.";

  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockReturnValue();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the draft while settings change between conversions and marks the EPUB they leave behind", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(new Blob(["epub"])))
      .mockResolvedValueOnce(new Response(new Blob(["epub"])));
    await renderBuildForm("en");
    await addImages("1.png", "2.png");
    changeTitle("First");
    const settings = openDisclosure("Layout and image settings");
    fireEvent.change(
      settings.getByRole("combobox", { name: "First spread page" }),
      { target: { value: "center" } }
    );
    await generate();
    await screen.findByText(/^Downloaded the EPUB/u);

    expect(screen.queryByText(staleEpub)).toBeNull();

    changeTitle("Second");

    expect(screen.getByText(staleEpub)).toBeDefined();

    changeTitle("First");

    expect(screen.queryByText(staleEpub)).toBeNull();

    changeTitle("Second");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Binding direction" }),
      { target: { value: "ltr" } }
    );

    expect(screen.getByText(staleEpub)).toBeDefined();

    await generate();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await screen.findByText(/^Downloaded the EPUB/u);

    const sent = fetcher.mock.lastCall?.[1]?.body as FormData;

    expect({
      direction: sent.get("direction"),
      images: sent.getAll("images").map((file) => (file as File).name),
      selected: screen.getByText(/^Selected:/u).textContent,
      spread: sent.get("spread"),
      stale: screen.queryByText(staleEpub),
      title: sent.get("title"),
    }).toStrictEqual({
      direction: "ltr",
      images: ["1.png", "2.png"],
      selected: "Selected: 2 files",
      spread: "center",
      stale: null,
      title: "Second",
    });
  });

  it("generates a CBZ without the EPUB settings, which come back with EPUB", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Blob(["cbz"])));
    await renderBuildForm("en");
    await addImages("1.png", "2.png");
    changeTitle("Comic");
    const settings = openDisclosure("Layout and image settings");
    // Neither the missing identifier nor the unfinished page size matters to a
    // CBZ that keeps its images as they are.
    fireEvent.change(
      openDisclosure("Publication details").getByRole("combobox", {
        name: "Publication identity",
      }),
      { target: { value: "reuse" } }
    );
    fireEvent.change(
      settings.getByRole("combobox", { name: "Fixed-layout page size" }),
      { target: { value: "manual" } }
    );
    const format = screen.getByRole("combobox", { name: "File format" });

    const shown = countEpubControls();
    fireEvent.change(format, { target: { value: "cbz" } });
    const page = openPageSettings("Page settings for 2.png");

    expect({
      controls: [shown, countEpubControls()],
      help: screen.getByText(/^A CBZ holds only the page images/u).id,
      placement: page.queryByRole("combobox", {
        name: "Page placement for 2.png",
      }),
      rotation: !!page.queryByRole("combobox", { name: "Rotation for 2.png" }),
    }).toStrictEqual({
      controls: [6, 0],
      help: format.getAttribute("aria-describedby"),
      placement: null,
      rotation: true,
    });

    closePageSettings();
    await act(() =>
      fireEvent.click(
        screen.getByRole("button", { name: "Generate and download CBZ" })
      )
    );
    await screen.findByText(/^Downloaded the CBZ/u);

    const sent = fetcher.mock.lastCall?.[1]?.body as FormData;

    expect(
      Object.fromEntries([...sent].filter(([name]) => name !== "images"))
    ).toStrictEqual({
      cover: "true",
      direction: "rtl",
      language: "en",
      layout: "pre-paginated",
      output_format: "cbz",
      spread: "right",
      title: "Comic",
      viewport: "original",
    });

    fireEvent.change(format, { target: { value: "epub" } });

    expect(
      screen.getByRole<HTMLSelectElement>("combobox", {
        name: "Publication identity",
        hidden: true,
      }).value
    ).toBe("reuse");
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Generate and download EPUB",
      }).disabled
    ).toBe(true);
  });

  it("marks a conversion error once the draft moves on, and only that error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ code: "invalid_image", message: "" }, { status: 400 })
    );
    await renderBuildForm("en");
    await addImages("1.png");
    await generate();
    await screen.findByText("Failed to parse an image.");

    expect(screen.queryByText(staleError)).toBeNull();

    changeTitle("Changed");

    expect(screen.getByText(staleError)).toBeDefined();

    fireEvent.change(getImagePicker(), {
      target: { files: [new File(["text"], "a.txt", { type: "text/plain" })] },
    });

    expect(
      screen.getByText("Please select image, ZIP, or CBZ files.")
    ).toBeDefined();
    expect(screen.queryByText(staleError)).toBeNull();
  });

  it("moves to the image picker when a conversion lacks images", async () => {
    await renderBuildForm("en");

    expect(screen.getByText("No images selected")).toBeDefined();

    await generate();
    await screen.findByText("Please select at least one image.");
    await waitFor(() => expect(document.activeElement).toBe(getImagePicker()));
  });

  it("opens the closed section that a missing identifier belongs to", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    await renderBuildForm("en");
    await addImages("1.png");
    const details = screen
      .getByText("Publication details", { selector: "summary" })
      .closest("details") as HTMLDetailsElement;
    fireEvent.change(
      within(details).getByRole("combobox", {
        hidden: true,
        name: "Publication identity",
      }),
      { target: { value: "reuse" } }
    );
    await generate();
    await screen.findByText("Enter an identifier to reuse it.");

    expect({
      open: details.open,
      requests: fetcher.mock.calls,
    }).toStrictEqual({ open: true, requests: [] });
  });

  it("offers presets before the settings they change, outside the form submission", async () => {
    await renderBuildForm("en");
    const presets = openDisclosure("Build presets");
    const name = presets.getByRole<HTMLInputElement>("textbox", {
      name: "Preset name",
    });

    expect({
      before:
        name.compareDocumentPosition(
          screen.getByRole("combobox", { name: "Binding direction" })
        ) === Node.DOCUMENT_POSITION_FOLLOWING,
      form: name.form,
    }).toStrictEqual({ before: true, form: null });
  });
});

const openPresets = (label = "Build presets") => openDisclosure(label);

// jsdom's File has no stream() to read an archive with.
const createArchive = (names: string[], name = "book.cbz") =>
  new NodeFile(
    [
      zipSync(
        Object.fromEntries(
          names.map((path) => [path, new TextEncoder().encode(path)])
        )
      ),
    ],
    name
  ) as unknown as File;

const getPages = () =>
  screen
    .queryAllByRole("article")
    .map((card) => card.getAttribute("aria-label"));

const isSubmitDisabled = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: "Generate and download EPUB",
  }).disabled;

const selectFiles = (input: HTMLInputElement, files: File[]) =>
  act(() => fireEvent.change(input, { target: { files } }));

const waitForImport = () =>
  waitFor(() => {
    expect(screen.queryByRole("button", { name: "Cancel import" })).toBeNull();
  });

describe("build file import", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLInputElement.prototype, "webkitdirectory");
  });

  it("adds the images of an archive after the current pages and sorts by path", async () => {
    await renderBuildForm("en");
    await addImages("z.png");
    await selectFiles(getImagePicker(), [
      createArchive(["b/1.png", "a/10.png", "a/2.png", "notes.txt"]),
    ]);
    await waitForImport();

    expect(getPages()).toStrictEqual(["z.png", "2.png", "10.png", "1.png"]);

    fireEvent.click(screen.getByRole("button", { name: "Sort by name" }));

    expect(getPages()).toStrictEqual(["2.png", "10.png", "1.png", "z.png"]);
  });

  it("submits the images of an archive and not the archive", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ code: "build_failed", message: "" }, { status: 400 })
      );
    vi.stubGlobal("fetch", fetcher);
    await renderBuildForm("en");
    await selectFiles(getImagePicker(), [createArchive(["b.png", "a.png"])]);
    await waitForImport();
    await act(() =>
      fireEvent.click(
        screen.getByRole("button", { name: "Generate and download EPUB" })
      )
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const body = fetcher.mock.calls[0]?.[1]?.body as FormData;

    expect(
      [...body.values()].flatMap((value) =>
        typeof value === "string" ? [] : [value.name]
      )
    ).toStrictEqual(["a.png", "b.png"]);
  });

  it("imports a dropped archive", async () => {
    await renderBuildForm("en");
    const { form } = getImagePicker();
    if (!form) {
      throw new Error("Expected the image picker to have a form");
    }
    await act(() =>
      fireEvent.drop(form, {
        dataTransfer: { files: [createArchive(["1.png"])] },
      })
    );
    await waitForImport();

    expect(getPages()).toStrictEqual(["1.png"]);
  });

  it("offers a folder where the browser can select one", async () => {
    Object.defineProperty(HTMLInputElement.prototype, "webkitdirectory", {
      configurable: true,
      value: false,
    });
    await renderBuildForm("en");
    const file = new File(["1"], "1.png", { type: "image/png" });
    Object.defineProperty(file, "webkitRelativePath", {
      value: "book/1.png",
    });
    const input = document.querySelector<HTMLInputElement>(
      "input[webkitdirectory]"
    );
    if (!input) {
      throw new Error("Expected a folder input");
    }

    expect(
      screen.getByRole("button", { name: "Select a folder" })
    ).toBeDefined();

    await selectFiles(input, [file]);
    await waitForImport();

    expect(getPages()).toStrictEqual(["1.png"]);
  });

  it("keeps the pages and their submission when an import fails", async () => {
    await renderBuildForm("en", undefined, { maxPages: 2 });
    await addImages("1.png");
    await selectFiles(getImagePicker(), [createArchive(["2.png", "3.png"])]);
    await waitForImport();

    expect(screen.getByText("A book can have up to 2 pages.")).toBeDefined();

    await selectFiles(getImagePicker(), [
      new NodeFile(["damaged"], "bad.zip") as unknown as File,
    ]);
    await waitForImport();

    expect(
      screen.getByText("“bad.zip” is damaged or is not a ZIP file.")
    ).toBeDefined();
    expect(getPages()).toStrictEqual(["1.png"]);
    expect(isSubmitDisabled()).toBe(false);
  });

  it("cancels an import across a language switch and leaves the pages alone", async () => {
    const switchLocale = await renderBuildForm("en");
    await addImages("1.png");
    const archive = createArchive(["2.png"]);
    const slice = archive.slice.bind(archive);
    const reading = Promise.withResolvers<undefined>();
    vi.spyOn(archive, "slice").mockImplementation((...range) => {
      const blob = slice(...range);
      vi.spyOn(blob, "arrayBuffer").mockImplementation(async () => {
        await reading.promise;
        return await slice(...range).arrayBuffer();
      });
      return blob;
    });
    await selectFiles(getImagePicker(), [archive]);

    expect(screen.getAllByText("Looking for images…")).toHaveLength(2);
    expect(getImagePicker().disabled).toBe(true);
    expect(isSubmitDisabled()).toBe(true);

    await switchLocale("ja");
    fireEvent.click(
      screen.getByRole("button", { name: "取り込みをキャンセル" })
    );
    await act(() => reading.resolve(undefined));
    await switchLocale("en");
    await waitForImport();

    expect(getPages()).toStrictEqual(["1.png"]);
    expect(isSubmitDisabled()).toBe(false);
  });
});

describe("build presets", () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem(buildPresetsKey);
    vi.restoreAllMocks();
  });

  it("saves reusable settings and applies, updates, and deletes them after a fresh mount", async () => {
    const settings: BuildSettings = {
      direction: "ltr",
      imageQuality: {
        format: "jpeg",
        jpegQuality: "85",
        longEdge: "1500",
        preset: "custom",
      },
      layout: "pre-paginated",
      outputFormat: "epub",
      profile: "kindle",
      splitPolicy: "keep",
      spread: "center",
      viewport: {
        height: "1200",
        mode: "manual",
        normalizeRaster: true,
        width: "800",
      },
    };
    const drafts = createDrafts();
    drafts.set("build.values", {
      ...getEmptyBuildValues(),
      ...settings,
      authors: [{ id: "author-1", value: "Original author" }],
      buildAssets: [
        createBuildAsset(
          new File(["image"], "private-page.png", { type: "image/png" })
        ),
      ],
      cover: false,
      metadata: { identifier: "original-id", reuseIdentifier: true },
      title: "Original title",
    });
    const limits = Promise.resolve(config);
    await act(async () => {
      render(buildFormTree("en", limits, drafts));
      await limits;
    });

    const original = openPresets();
    fireEvent.change(original.getByRole("textbox", { name: "Preset name" }), {
      target: { value: "  Reader  " },
    });
    fireEvent.click(
      original.getByRole("button", { name: "Save as new preset" })
    );

    expect({
      document: JSON.parse(localStorage.getItem(buildPresetsKey) ?? ""),
      feedback: original.getByRole("status").textContent,
    }).toStrictEqual({
      document: { presets: [{ name: "Reader", settings }], version: 1 },
      feedback: "Preset saved.",
    });

    cleanup();

    const nextBook = {
      ...getEmptyBuildValues(),
      authors: [{ id: "author-1", value: "Next author" }],
      language: "en",
      metadata: { identifier: "next-id", reuseIdentifier: true },
      title: "Next title",
    };
    const nextDrafts = createDrafts();
    nextDrafts.set("build.values", nextBook);
    nextDrafts.set("build.isLanguagePicked", true);
    const directLimits = Promise.resolve({ ...config, directUploads: true });
    const { rerender } = await act(async () => {
      const result = render(buildFormTree("ja", directLimits, nextDrafts));
      await directLimits;
      return result;
    });

    const japanese = openPresets("変換プリセット");
    fireEvent.change(
      japanese.getByRole("combobox", { name: "保存済みプリセット" }),
      { target: { value: "Reader" } }
    );

    expect(nextDrafts.get("build.values")).toMatchObject(nextBook);

    fireEvent.click(japanese.getByRole("button", { name: "プリセットを適用" }));
    await waitFor(() => {
      expect({
        draft: nextDrafts.get("build.values"),
        feedback: japanese.getByRole("status").textContent,
      }).toMatchObject({
        draft: { ...nextBook, ...settings },
        feedback: "プリセットを適用しました。",
      });
    });

    await act(async () => {
      rerender(buildFormTree("en", directLimits, nextDrafts));
      await directLimits;
    });
    const english = openPresets();
    fireEvent.change(english.getByRole("combobox", { name: "Saved presets" }), {
      target: { value: "Reader" },
    });
    fireEvent.change(english.getByRole("textbox", { name: "Preset name" }), {
      target: { value: "Pocket reader" },
    });
    fireEvent.change(
      screen.getByRole("combobox", { name: "Binding direction" }),
      {
        target: { value: "rtl" },
      }
    );
    fireEvent.click(
      english.getByRole("button", {
        name: "Update preset from current settings",
      })
    );

    expect({
      document: JSON.parse(localStorage.getItem(buildPresetsKey) ?? ""),
      feedback: english.getByRole("status").textContent,
    }).toStrictEqual({
      document: {
        presets: [
          {
            name: "Pocket reader",
            settings: { ...settings, direction: "rtl" },
          },
        ],
        version: 1,
      },
      feedback: "Preset updated.",
    });

    fireEvent.click(english.getByRole("button", { name: "Delete preset" }));

    expect({
      document: JSON.parse(localStorage.getItem(buildPresetsKey) ?? ""),
      draft: nextDrafts.get("build.values"),
      feedback: english.getByRole("status").textContent,
    }).toMatchObject({
      document: { presets: [], version: 1 },
      draft: { ...nextBook, ...settings, direction: "rtl" },
      feedback: "Preset deleted.",
    });
  });

  it("preserves a preset collection from a newer version", async () => {
    const stored = '{"presets":[],"version":2}';
    localStorage.setItem(buildPresetsKey, stored);
    await renderBuildForm("en");

    const presets = openPresets();

    expect(presets.getByRole("status").textContent).toContain(
      "Presets are unavailable."
    );
    expect(
      presets
        .getByRole("button", { name: "Save as new preset" })
        .matches(":disabled")
    ).toBe(true);
    expect(localStorage.getItem(buildPresetsKey)).toBe(stored);
    expect(
      screen
        .getByRole("combobox", { name: "Binding direction" })
        .matches(":disabled")
    ).toBe(false);
  });

  it("reports a storage write failure without changing the saved list", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    await renderBuildForm("en");
    const presets = openPresets();
    fireEvent.change(presets.getByRole("textbox", { name: "Preset name" }), {
      target: { value: "Reader" },
    });
    fireEvent.click(
      presets.getByRole("button", { name: "Save as new preset" })
    );

    expect(presets.getByRole("status").textContent).toContain(
      "Presets are unavailable."
    );
    expect(presets.queryByRole("option", { name: "Reader" })).toBeNull();
    expect(localStorage.getItem(buildPresetsKey)).toBeNull();
  });
});
