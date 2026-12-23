import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { unzipSync, zipSync } from "fflate";

import { png } from "../integration/fixtures";
import {
  addImages,
  expectNoHorizontalOverflow,
  expectReachable,
  expectUsableTouchTargets,
  insertBlankAfter,
  openEditor,
  pageCards,
  pageOrder,
} from "./editor";

const generate = async (page: Page, format: "CBZ" | "EPUB") => {
  const downloading = page.waitForEvent("download");
  await page
    .getByRole("button", { name: `Generate and download ${format}` })
    .tap();
  const download = await downloading;
  return {
    buffer: await readFile(await download.path()),
    name: download.suggestedFilename(),
  };
};

const rotateDevice = async (page: Page) => {
  const size = page.viewportSize();
  if (!size) {
    throw new Error("The project has no viewport.");
  }
  await page.setViewportSize({ height: size.width, width: size.height });
};

/** Every input shows its image and page number, and the viewer can open. */
const expectPagePreviews = async (page: Page, count: number) => {
  await expect(
    page.getByRole("button", { name: "Open in the comic viewer" })
  ).toBeEnabled();

  const cards = pageCards(page);

  await expect(cards.getByText(/^EPUB pages? /u)).toHaveCount(count);
  await expect
    .poll(() =>
      cards.evaluateAll((elements) =>
        elements.every((card) => {
          const images = [...card.querySelectorAll("img")];
          return (
            images.length > 0 && images.every((image) => image.naturalWidth > 0)
          );
        })
      )
    )
    .toBe(true);
};

test("edits mixed-aspect images and downloads the EPUB", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 5);
  // Some WebKit builds replace a space in the name of a download.
  await page.getByLabel("Title", { exact: true }).fill("Mobile");
  await expectNoHorizontalOverflow(page);

  await test.step("insert a blank page", async () => {
    await insertBlankAfter(page, "page-2.png");

    await expect
      .poll(() => pageOrder(page))
      .toEqual([
        "page-1.png",
        "page-2.png",
        "Blank page",
        "page-3.png",
        "page-4.png",
        "page-5.png",
      ]);
  });

  await test.step("rotate one page and keep another intact", async () => {
    await page
      .getByRole("button", { name: "Page settings for page-3.png" })
      .tap();
    const settings = page.getByRole("dialog", { name: "Page settings" });

    // The landscape image splits by default.
    await expect(settings.getByText("Result: two EPUB pages")).toBeVisible();

    await settings
      .getByLabel("Split setting for page-3.png")
      .selectOption("keep");

    await expect(settings.getByText("Result: one EPUB page")).toBeVisible();

    await settings.getByRole("button", { name: "Next page" }).tap();
    await settings.getByLabel("Rotation for page-4.png").selectOption("90");

    await expect(settings.getByText("Result: two EPUB pages")).toBeVisible();

    await settings.getByRole("button", { name: "Close" }).tap();

    await expect(settings).toBeHidden();
  });

  await test.step("choose the cover and add a chapter", async () => {
    await page
      .getByRole("combobox", { name: "Cover image" })
      .selectOption({ index: 2 });

    await expect(
      pageCards(page).filter({ hasText: "page-2.png" }).getByText("Cover")
    ).toBeVisible();

    await page.getByText("Chapters and table of contents").tap();
    await page.getByRole("button", { name: "Add chapter" }).tap();
    await page.getByLabel("Title for chapter 1").fill("Opening");

    await expect(
      pageCards(page).first().getByText("Chapter: Opening")
    ).toBeAttached();

    await expectNoHorizontalOverflow(page);
    await expectUsableTouchTargets(page);
  });

  await test.step("read the preview", async () => {
    await page.getByRole("button", { name: "Open in the comic viewer" }).tap();
    const viewer = page.getByRole("dialog", { name: "Mobile" });
    const next = viewer.getByRole("button", { name: "Next page" });
    const previous = viewer.getByRole("button", { name: "Previous page" });
    const close = viewer.getByRole("button", {
      name: "Close the comic viewer",
    });

    await expect(viewer.getByText("1 / 7", { exact: true })).toBeVisible();

    for (const control of [next, close]) {
      await expect(control).toBeInViewport({ ratio: 0.99 });
    }
    await next.tap();

    await expect(viewer.getByText("1 / 7", { exact: true })).toBeHidden();

    await previous.tap();

    await expect(viewer.getByText("1 / 7", { exact: true })).toBeVisible();

    await close.tap();

    await expect(viewer).toBeHidden();
  });

  const epub = await generate(page, "EPUB");

  expect(epub.name).toBe("Mobile.epub");
  await expect(page.getByText(/^Downloaded the EPUB/u)).toBeVisible();
});

test("exports a CBZ of the edited pages", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 3);
  await page.getByLabel("Title", { exact: true }).fill("Comic");
  await page.getByLabel("File format").selectOption("CBZ");

  // The landscape third image splits by default.
  await expect(pageCards(page).last()).toContainText("CBZ pages 3–4");
  await expect(page.getByLabel("Language", { exact: true })).toBeHidden();

  await expectNoHorizontalOverflow(page);
  await expectUsableTouchTargets(page);

  const cbz = await generate(page, "CBZ");

  expect(cbz.name).toBe("Comic.cbz");
  expect(Object.keys(unzipSync(cbz.buffer))).toEqual([
    "001.png",
    "002.png",
    "003.png",
    "004.png",
  ]);
});

test("imports a ZIP archive", async ({ page }) => {
  await openEditor(page, "build");
  await page.getByRole("button", { name: /^Image files/u }).setInputFiles({
    buffer: Buffer.from(
      zipSync({
        "__MACOSX/._1.png": new Uint8Array(4),
        "book/10.png": png(400, 600),
        "book/2.png": png(600, 400),
      })
    ),
    mimeType: "application/zip",
    name: "book.zip",
  });

  await expect.poll(() => pageOrder(page)).toEqual(["2.png", "10.png"]);

  await expectPagePreviews(page, 2);
  await expectNoHorizontalOverflow(page);
  await expectUsableTouchTargets(page);
});

test("extracts a generated EPUB into an existing draft", async ({ page }) => {
  await openEditor(page, "build");
  await page.getByLabel("Title", { exact: true }).fill("Existing draft");
  await addImages(page, 2);
  const epub = await generate(page, "EPUB");

  await page.getByRole("tab", { name: "EPUB to images" }).tap();
  await page.getByRole("button", { name: /^EPUB file/u }).setInputFiles({
    buffer: epub.buffer,
    mimeType: "application/epub+zip",
    name: epub.name,
  });

  await test.step("inspect", async () => {
    await page.getByRole("button", { name: "Inspect EPUB" }).tap();

    await expect(
      page.getByRole("heading", { name: "EPUB inspection" })
    ).toBeVisible();

    await expectNoHorizontalOverflow(page);
  });

  await test.step("extract and select", async () => {
    await page.getByRole("button", { name: "Extract images" }).tap();

    await expect(
      page.getByRole("heading", { name: "Extracted images (2)" })
    ).toBeVisible();

    await expectNoHorizontalOverflow(page);

    const images = page.getByRole("checkbox", { name: /^Select /u });
    await images.nth(0).tap();
    await images.nth(1).tap();

    await expect(page.getByText("2 of 2 selected")).toBeVisible();
    // The bar with the actions stays on screen above the last image.
    await expect(
      page.getByRole("button", { name: "Add selected images to Build" })
    ).toBeInViewport({ ratio: 0.99 });

    await images.nth(0).tap();

    await expect(page.getByText("1 of 2 selected")).toBeVisible();

    await expectUsableTouchTargets(page);
  });

  await test.step("download", async () => {
    for (const [action, format, filename] of [
      ["Download all images", "zip", /\.zip$/u],
      ["Download selected images", "zip", /^selected-images\.zip$/u],
      ["Download all images", "cbz", /\.cbz$/u],
      ["Download selected images", "cbz", /^selected-images\.cbz$/u],
    ] as const) {
      await page.getByLabel("Download format").selectOption(format);
      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: action }).tap();
      const download = await downloading;

      expect(download.suggestedFilename()).toMatch(filename);
    }
  });

  await test.step("add to the draft", async () => {
    await page
      .getByRole("button", { name: "Add selected images to Build" })
      .tap();
    await page.getByRole("link", { name: "Open Build" }).tap();

    await expect(pageCards(page)).toHaveCount(3);

    await expectPagePreviews(page, 3);

    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
      "Existing draft"
    );
    await expect(
      page.getByRole("button", { name: "Keep draft settings" })
    ).toBeVisible();

    await expectNoHorizontalOverflow(page);
  });
});

test("restores the page previews after a mode switch", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 2);
  const thumbnails = () =>
    pageCards(page)
      .getByRole("img")
      .evaluateAll((images) =>
        images.map((image) => image.getAttribute("src"))
      );
  const released = await thumbnails();

  await page.getByRole("tab", { name: "EPUB to images" }).tap();

  await expect(
    page.getByRole("button", { name: /^EPUB file/u })
  ).toBeAttached();

  await page.getByRole("tab", { name: "Images to EPUB" }).tap();

  await expect(pageCards(page)).toHaveCount(2);
  // The page shows the released thumbnails until it has read the images again.
  await expect.poll(thumbnails).not.toEqual(released);

  await expectPagePreviews(page, 2);
});

test("keeps the draft when the device rotates", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 3);
  await page.getByLabel("Title", { exact: true }).fill("Rotated");
  await page.getByText("Chapters and table of contents").tap();
  await page.getByRole("button", { name: "Add chapter" }).tap();
  await page.getByLabel("Title for chapter 1").fill("Opening");
  await page
    .getByRole("button", { name: "Page settings for page-3.png" })
    .tap();
  const settings = page.getByRole("dialog", { name: "Page settings" });
  await settings.getByLabel("Rotation for page-3.png").selectOption("90");

  await rotateDevice(page);

  await expect(settings.getByLabel("Rotation for page-3.png")).toHaveValue(
    "90"
  );

  await expectNoHorizontalOverflow(page);
  await expectReachable(settings.getByRole("button", { name: "Close" }));
  await settings.getByRole("button", { name: "Close" }).tap();

  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Rotated"
  );
  await expect(page.getByLabel("Title for chapter 1")).toHaveValue("Opening");
  await expect(pageCards(page)).toHaveCount(3);

  await expectNoHorizontalOverflow(page);
});

test("keeps dialog controls reachable in the height a keyboard leaves", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 4);
  // Emulation has no on-screen keyboard, so this only takes its space away.
  const size = page.viewportSize();
  await page.setViewportSize({
    height: Math.round((size?.height ?? 0) * 0.55),
    width: size?.width ?? 0,
  });

  await page
    .getByRole("button", { name: "Page settings for page-3.png" })
    .tap();
  const settings = page.getByRole("dialog", { name: "Page settings" });
  for (const control of [
    settings.getByRole("button", { name: "Next page" }),
    settings.getByLabel("Rotation for page-3.png"),
    settings.getByLabel("Split setting for page-3.png"),
    settings.getByLabel("Background color for page-3.png"),
    settings.getByRole("button", { name: "Close" }),
  ]) {
    await expectReachable(control);
  }
});
