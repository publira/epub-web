import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync, zipSync } from "fflate";

import { png } from "../integration/fixtures";
import {
  addImages,
  expectNoHorizontalOverflow,
  insertBlankAfter,
  openEditor,
  pageCards,
  pageOrder,
  pageRows,
  reorderHandle,
} from "./editor";

const generateButton = (page: Page) =>
  page.getByRole("button", { name: "Generate and download EPUB" });

const countSpineItems = (epub: Uint8Array) => {
  const files = unzipSync(epub);
  const opf = Object.keys(files).find((name) => name.endsWith(".opf"));
  return opf ? strFromU8(files[opf]).match(/<itemref\b/gu)?.length : undefined;
};

test("lays eight mixed images out in rows and counts the pages of the EPUB", async ({
  page,
}) => {
  await openEditor(page, "build");
  // The third and the sixth image are landscape.
  await addImages(page, 8);

  expect(await pageRows(page)).toHaveLength(2);

  for (const card of await pageCards(page).all()) {
    await expect(card).toBeInViewport({ ratio: 0.99 });
  }

  await insertBlankAfter(page, "page-2.png");

  await expect(page.getByRole("article", { name: "Blank page" })).toBeFocused();

  await page
    .getByRole("button", { name: "Page settings for page-6.png" })
    .click();
  const settings = page.getByRole("dialog", { name: "Page settings" });
  await settings
    .getByLabel("Split setting for page-6.png")
    .selectOption("keep");
  await settings.getByRole("button", { name: "Close" }).click();

  await expect(
    page.getByText(
      "8 images · 1 blank page · 1 image split in two · 10 EPUB pages"
    )
  ).toBeVisible();

  const downloading = page.waitForEvent("download");
  await generateButton(page).click();
  const download = await downloading;

  expect(countSpineItems(await readFile(await download.path()))).toBe(10);
});

const nestedBook = {
  "ch1/1.png": png(400, 600),
  "ch1/10.png": png(400, 600),
  "ch1/2.png": png(400, 600),
  "ch2/3.png": png(400, 600),
  "notes.txt": new TextEncoder().encode("notes"),
};
const nestedOrder = ["1.png", "2.png", "10.png", "3.png"];

test("builds an EPUB from a CBZ archive", async ({ page }) => {
  await openEditor(page, "build");
  await page.getByRole("button", { name: /^Image files/u }).setInputFiles({
    buffer: Buffer.from(zipSync(nestedBook)),
    mimeType: "",
    name: "book.cbz",
  });

  await expect.poll(() => pageOrder(page)).toEqual(nestedOrder);

  const downloading = page.waitForEvent("download");
  await generateButton(page).click();
  const download = await downloading;

  expect(countSpineItems(await readFile(await download.path()))).toBe(4);
});

test("imports a folder with its subfolders", async ({ page }) => {
  const parent = await mkdtemp(path.join(tmpdir(), "epub-web-"));
  try {
    for (const [name, content] of Object.entries(nestedBook)) {
      const file = path.join(parent, "book", name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    await openEditor(page, "build");

    await test.step("select the folder", async () => {
      const choosing = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Select a folder" }).click();
      const chooser = await choosing;
      await chooser.setFiles(path.join(parent, "book"));

      await expect.poll(() => pageOrder(page)).toEqual(nestedOrder);
    });

    await test.step("drop the folder", async () => {
      const client = await page.context().newCDPSession(page);
      for (const type of ["dragEnter", "dragOver", "drop"] as const) {
        await client.send("Input.dispatchDragEvent", {
          data: {
            dragOperationsMask: 1,
            files: [path.join(parent, "book")],
            items: [],
          },
          type,
          x: 300,
          y: 300,
        });
      }

      await expect
        .poll(() => pageOrder(page))
        .toEqual([...nestedOrder, ...nestedOrder]);
    });
  } finally {
    await rm(parent, { force: true, recursive: true });
  }
});

test("reorders pages across rows with the mouse and the keyboard", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 8);

  await test.step("drag the thumbnail into the first row", async () => {
    // Moving in steps starts the drag before the pointer reaches the target.
    // The thumbnail is in the middle of the card.
    await pageCards(page).nth(7).hover();
    await page.mouse.down();
    const target = await pageCards(page).nth(1).boundingBox();
    await page.mouse.move(
      (target?.x ?? 0) + (target?.width ?? 0) / 2,
      (target?.y ?? 0) + (target?.height ?? 0) / 2,
      { steps: 10 }
    );
    await page.mouse.up();

    await expect
      .poll(() => pageOrder(page))
      .toEqual([1, 8, 2, 3, 4, 5, 6, 7].map((number) => `page-${number}.png`));
  });

  await test.step("move the page back a row with the keyboard", async () => {
    await reorderHandle(page, "page-8.png").focus();
    await page.keyboard.press("Space");

    await expect(
      page.getByText("Dragging page-8.png. Position 2 of 8.")
    ).toBeAttached();

    await page.keyboard.press("ArrowDown");

    await expect(
      page.getByText("Dragging page-8.png. Position 7 of 8.")
    ).toBeAttached();

    await page.keyboard.press("Space");

    await expect
      .poll(() => pageOrder(page))
      .toEqual([1, 2, 3, 4, 5, 6, 8, 7].map((number) => `page-${number}.png`));
  });
});

test("navigates and reorders a long list next to its controls", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 60);
  await expectNoHorizontalOverflow(page);
  // The list scrolls on its own, so what follows it stays within reach.
  const height = await page.evaluate(
    () => document.documentElement.scrollHeight / window.innerHeight
  );

  expect(height).toBeLessThan(2);

  await page
    .getByRole("combobox", { name: "Page to go to" })
    .selectOption({ label: "Image 58 · page-58.png · EPUB page 77" });
  await page.getByRole("button", { name: "Go to page" }).click();
  const card = page.getByRole("article", { name: "page-58.png" });

  await expect(card).toBeFocused();
  await expect(card).toBeInViewport({ ratio: 0.99 });

  await reorderHandle(page, "page-58.png").focus();
  await page.keyboard.press("Space");

  await expect(
    page.getByText("Dragging page-58.png. Position 58 of 60.")
  ).toBeAttached();

  await page.keyboard.press("ArrowLeft");

  await expect(
    page.getByText("Dragging page-58.png. Position 57 of 60.")
  ).toBeAttached();

  await page.keyboard.press("Space");

  await expect
    .poll(async () => {
      const order = await pageOrder(page);
      return order.slice(55, 59);
    })
    .toEqual(["page-56.png", "page-58.png", "page-57.png", "page-59.png"]);
});

test("keeps the pages in rows at every width", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 8);
  for (const [width, columns] of [
    [1024, 4],
    [768, 4],
    [360, 2],
    [320, 1],
  ] as const) {
    await test.step(`${width} px`, async () => {
      await page.setViewportSize({ height: 900, width });
      await expectNoHorizontalOverflow(page);
      const rows = await pageRows(page);

      // Below the narrowest phones the pages become a single column.
      expect(rows.length).toBe(Math.ceil(8 / columns));
    });
  }
});
