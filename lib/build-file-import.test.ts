import { zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

import { selectClientMessages } from "#locales/client";
import { loadMessages } from "#locales/test-catalogs";

import { createBuildAsset, createBuildBlank } from "./build";
import {
  BuildFileImportError,
  importBuildFiles,
  maxImportEntries,
  needsBuildFileImport,
  readDroppedSelection,
} from "./build-file-import";
import type { BuildFileImportProgress } from "./build-file-import";
import { createAppIntl } from "./i18n";

type ImportOptions = Parameters<typeof importBuildFiles>[1];

const intl = createAppIntl(
  "en",
  selectClientMessages(await loadMessages("en"))
);

const createArchive = (files: Record<string, string>, name = "book.cbz") =>
  new File(
    [
      new Uint8Array(
        zipSync(
          Object.fromEntries(
            Object.entries(files).map(([path, text]) => [
              path,
              new TextEncoder().encode(text),
            ])
          )
        )
      ),
    ],
    name
  );

/** A file from a folder picker, whose path starts with the chosen folder. */
const createFolderFile = (path: string) => {
  const file = new File([path], path.split("/").at(-1) ?? "");
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
};

interface Tree {
  [name: string]: Tree | string;
}

const createEntry = (name: string, content: Tree | string): FileSystemEntry => {
  if (typeof content === "string") {
    return {
      file: (resolve: FileCallback) => resolve(new File([content], name)),
      isDirectory: false,
      isFile: true,
      name,
    } as FileSystemFileEntry;
  }
  return {
    createReader: () => {
      const entries = Object.entries(content);
      return {
        // Browsers return a large folder in several batches.
        readEntries: (resolve: FileSystemEntriesCallback) =>
          resolve(
            entries
              .splice(0, 2)
              .map(([child, value]) => createEntry(child, value))
          ),
      };
    },
    isDirectory: true,
    isFile: false,
    name,
  } as unknown as FileSystemDirectoryEntry;
};

const createDirectory = (name: string, content: Tree) =>
  createEntry(name, content) as FileSystemDirectoryEntry;

const importFiles = (
  files: File[],
  options: Partial<ImportOptions> = {},
  directories: FileSystemDirectoryEntry[] = []
) =>
  importBuildFiles(
    { directories, files },
    {
      limits: { maxAssetBytes: 0, maxPages: 0, maxUploadMB: 0 },
      onProgress: () => null,
      readEntries: () => [],
      signal: new AbortController().signal,
      ...options,
    }
  );

const getError = async (files: File[], options?: Partial<ImportOptions>) => {
  const error: unknown = await importFiles(files, options).catch(
    (error_: unknown) => error_
  );
  if (!(error instanceof BuildFileImportError)) {
    throw new TypeError("Expected an import error", { cause: error });
  }
  return error.text(intl);
};

describe(importBuildFiles, () => {
  it("imports the images of an archive in the natural order of their paths", async () => {
    const archive = createArchive({
      "__MACOSX/ch1/._1.png": "resource fork",
      "ch1/": "",
      "ch1/1.png": "one",
      "ch1/10.JPG": "ten",
      "ch1/2.webp": "two",
      "ch1/.hidden/3.png": "hidden",
      "ch1/@eaDir/1.png": "preview",
      "ch10/1.gif": "last",
      "ch2/deep/1.jpeg": "nested",
      "ch2/.DS_Store": "system",
      "cover.svg": "script",
      "readme.txt": "text",
    });

    const assets = await importFiles([archive]);

    expect(
      assets.map(({ file, path }) => [path, file.name, file.type])
    ).toStrictEqual([
      ["book.cbz/ch1/1.png", "1.png", "image/png"],
      ["book.cbz/ch1/2.webp", "2.webp", "image/webp"],
      ["book.cbz/ch1/10.JPG", "10.JPG", "image/jpeg"],
      ["book.cbz/ch2/deep/1.jpeg", "1.jpeg", "image/jpeg"],
      ["book.cbz/ch10/1.gif", "1.gif", "image/gif"],
    ]);
    await expect((assets[1].file as File).text()).resolves.toBe("two");
  });

  it("orders names that only differ in zeros or case the same every time", async () => {
    const names = ["01.png", "1.png", "A.png", "a.png"];
    const paths = await Promise.all(
      [names, names.toReversed()].map(async (order) => {
        const assets = await importFiles([
          createArchive(Object.fromEntries(order.map((name) => [name, name]))),
        ]);
        return assets.map(({ file }) => file.name);
      })
    );

    expect(paths).toStrictEqual([names, names]);
  });

  it("combines archives, folders, and separate images", async () => {
    const assets = await importFiles(
      [
        new File(["loose"], "cover.png", { type: "image/png" }),
        new File(["notes"], "notes.txt", { type: "text/plain" }),
        createArchive({ "1.png": "b" }, "b.zip"),
        createFolderFile(".album/2.png"),
        createFolderFile(".album/10.png"),
        createFolderFile(".album/.cache/1.png"),
      ],
      undefined,
      [
        createDirectory("a", {
          "1.png": "1",
          "2.png": "2",
          "3.txt": "3",
          __MACOSX: { "1.png": "x" },
          nested: { "4.png": "4" },
        }),
      ]
    );

    expect(assets.map(({ path }) => path)).toStrictEqual([
      ".album/2.png",
      ".album/10.png",
      "a/1.png",
      "a/2.png",
      "a/nested/4.png",
      "b.zip/1.png",
      "cover.png",
    ]);
  });

  it.each([
    "../1.png",
    "/1.png",
    String.raw`C:\1.png`,
    String.raw`a\..\..\1.txt`,
    "a\n.png",
  ])("rejects an archive with the path %j", async (path) => {
    await expect(
      getError([createArchive({ "1.png": "1", [path]: "2" })])
    ).resolves.toBe(
      "“book.cbz” contains unsafe file paths, so it was not imported."
    );
  });

  it("keeps an archive whose unrelated files have unusual names", async () => {
    await expect(
      importFiles([createArchive({ "1.png": "1", "Icon\r": "" })])
    ).resolves.toHaveLength(1);
  });

  it("names the archive that is damaged", async () => {
    await expect(
      getError([
        createArchive({ "1.png": "1" }),
        new File(["not a ZIP file"], "broken.zip"),
      ])
    ).resolves.toBe("“broken.zip” is damaged or is not a ZIP file.");
  });

  it("explains a selection without supported images", async () => {
    await expect(
      getError([createArchive({ "readme.txt": "text" })])
    ).resolves.toBe("No PNG, JPEG, GIF, or WebP images were found.");
  });

  it("checks the limits together with the current pages before extracting", async () => {
    const onProgress = vi.fn<ImportOptions["onProgress"]>();
    const archive = createArchive({
      "1.png": "1".repeat(1024 * 1024),
      "2.png": "2",
    });
    const limits = { maxAssetBytes: 0, maxPages: 0, maxUploadMB: 0 };
    const pages = [
      createBuildBlank(),
      createBuildAsset(new File(["current"], "current.png")),
    ];
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- returns the pages of this test
    const readEntries = () => pages;
    const errors = await Promise.all(
      [
        { ...limits, maxPages: 3 },
        { ...limits, maxAssetBytes: 1024 },
        { ...limits, maxUploadMB: 1 },
      ].map((limit) =>
        getError([archive], { limits: limit, onProgress, readEntries })
      )
    );

    expect(errors).toStrictEqual([
      "An EPUB can have up to 3 pages.",
      "Each image can be up to 0.0 MiB.",
      "Each request can be up to 1 MiB.",
    ]);
    expect(onProgress).not.toHaveBeenCalled();
    await expect(
      importFiles([archive], {
        limits: { ...limits, maxPages: 4 },
        readEntries,
      })
    ).resolves.toHaveLength(2);
  });

  it("limits an archive and its images without a configured upload limit", async () => {
    const large = createArchive({ "1.png": "1" });
    Object.defineProperty(large, "size", { value: 1024 ** 3 + 1 });
    const image = createFolderFile("book/1.png");
    Object.defineProperty(image, "size", { value: 1024 ** 3 + 1 });

    await expect(getError([large])).resolves.toBe(
      "“book.cbz” is too large to import. An archive can be up to 1,024.0 MiB."
    );
    await expect(getError([image])).resolves.toBe(
      "The images to import can be up to 1,024.0 MiB in total."
    );
  });

  it("limits the entries across the whole selection", async () => {
    const files = Array.from({ length: maxImportEntries }, (_, index) =>
      createFolderFile(`book/${index}.txt`)
    );

    await expect(
      getError([...files, createArchive({ "1.png": "1" })])
    ).resolves.toBe(
      "Archives and folders can hold up to 10,000 files and folders per import."
    );
  });

  it("reports progress and stops when canceled", async () => {
    const controller = new AbortController();
    const steps: BuildFileImportProgress[] = [];
    const result = importFiles(
      [createArchive({ "1.png": "1", "2.png": "2", "3.png": "3" })],
      {
        onProgress: (progress) => {
          steps.push(progress);
          if (progress.completed === 1) {
            controller.abort();
          }
        },
        signal: controller.signal,
      }
    );

    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(steps).toStrictEqual([
      { completed: 0, total: 3 },
      { completed: 1, total: 3 },
    ]);
  });
});

describe(needsBuildFileImport, () => {
  it.each([
    [new File([], "book.cbz"), true],
    [new File([], "book", { type: "application/zip" }), true],
    [createFolderFile("book/1.png"), true],
    [new File([], "1.png", { type: "image/png" }), false],
    [new File([], "book.epub", { type: "application/epub+zip" }), false],
  ])("tells whether %o has to be opened", (file, expected) => {
    expect(needsBuildFileImport({ directories: [], files: [file] })).toBe(
      expected
    );
  });
});

describe(readDroppedSelection, () => {
  it("separates folders from files", () => {
    const image = new File(["1"], "1.png");
    const placeholder = new File([], "book");
    const directory = createDirectory("book", {});
    const transfer = {
      items: [
        {
          getAsFile: () => image,
          kind: "file",
          webkitGetAsEntry: () => createEntry("1.png", "1"),
        },
        {
          getAsFile: () => placeholder,
          kind: "file",
          webkitGetAsEntry: () => directory,
        },
        { kind: "string" },
      ],
    } as unknown as DataTransfer;

    expect(readDroppedSelection([image, placeholder], transfer)).toStrictEqual({
      directories: [directory],
      files: [image],
    });
    expect(readDroppedSelection([image])).toStrictEqual({
      directories: [],
      files: [image],
    });
  });
});
