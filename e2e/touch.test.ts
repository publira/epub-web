import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import {
  addImages,
  openEditor,
  pageCards,
  pageOrder,
  pageRows,
  reorderHandle,
} from "./editor";

interface Point {
  x: number;
  y: number;
}

const position = async (target: Locator) => {
  const box = await target.boundingBox();
  if (!box) {
    throw new Error("The target is not visible.");
  }
  return box;
};

/**
 * Moves one finger from the center of the target by each offset in turn.
 * Playwright can only tap. The DevTools protocol sends touch input through the
 * browser's own gesture handling, which applies `touch-action`.
 */
const swipe = async (
  page: Page,
  target: Locator,
  offsets: Point[],
  steps: number
) => {
  await target.scrollIntoViewIfNeeded();
  const box = await position(target);
  const session = await page.context().newCDPSession(page);
  let x = box.x + box.width / 2;
  let y = box.y + box.height / 2;
  await session.send("Input.dispatchTouchEvent", {
    touchPoints: [{ x, y }],
    type: "touchStart",
  });
  for (const offset of offsets) {
    for (let step = 0; step < steps; step += 1) {
      x += offset.x / steps;
      y += offset.y / steps;
      await session.send("Input.dispatchTouchEvent", {
        touchPoints: [{ x, y }],
        type: "touchMove",
      });
    }
  }
  await session.send("Input.dispatchTouchEvent", {
    touchPoints: [],
    type: "touchEnd",
  });
  await session.detach();
};

/** Drags a pen from the center of one target to the center of another. */
const dragPen = async (page: Page, from: Locator, to: Locator) => {
  const [start, end] = await Promise.all(
    [from, to].map(async (target) => {
      const { height, width, x, y } = await position(target);
      return { x: x + width / 2, y: y + height / 2 };
    })
  );
  const session = await page.context().newCDPSession(page);
  const pen = { button: "left", clickCount: 1, pointerType: "pen" } as const;
  await session.send("Input.dispatchMouseEvent", {
    ...pen,
    ...start,
    type: "mousePressed",
  });
  const steps = 10;
  for (let step = 1; step <= steps; step += 1) {
    await session.send("Input.dispatchMouseEvent", {
      ...pen,
      buttons: 1,
      type: "mouseMoved",
      x: start.x + ((end.x - start.x) * step) / steps,
      y: start.y + ((end.y - start.y) * step) / steps,
    });
  }
  await session.send("Input.dispatchMouseEvent", {
    ...pen,
    ...end,
    type: "mouseReleased",
  });
  await session.detach();
};

const names = (count: number) =>
  Array.from({ length: count }, (_, index) => `page-${index + 1}.png`);

test("scrolls the document from the page list and keeps the order", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 8);
  const rows = await pageRows(page);

  expect(rows.length).toBeGreaterThan(1);

  const card = pageCards(page).nth(1);
  // The thumbnail covers most of a page, and is where a finger lands.
  const thumbnail = card.getByRole("img");
  await thumbnail.scrollIntoViewIfNeeded();
  const top = async () => {
    const { y } = await position(card);
    return y;
  };
  const before = await top();

  await swipe(page, thumbnail, [{ x: -30, y: -100 }], 10);

  await expect.poll(top).toBeLessThan(before - 50);
  expect(await pageOrder(page)).toEqual(names(8));
});

test("reorders a page by its handle", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 4);
  const [first, second] = await Promise.all(
    ["page-1.png", "page-2.png"].map((name) =>
      position(reorderHandle(page, name))
    )
  );

  await swipe(
    page,
    reorderHandle(page, "page-2.png"),
    [{ x: first.x - second.x, y: first.y - second.y }],
    10
  );

  await expect
    .poll(() => pageOrder(page))
    .toEqual(["page-2.png", "page-1.png", "page-3.png", "page-4.png"]);
});

test("reorders a page with a pen by its handle only", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 4);
  const thumbnail = (index: number) =>
    pageCards(page).nth(index).getByRole("img");
  await thumbnail(0).scrollIntoViewIfNeeded();

  // A pen scrolls like a finger, although the DevTools protocol only sends its
  // pointer events. Moving this page would change the order expected below.
  await dragPen(page, thumbnail(1), thumbnail(0));

  await dragPen(
    page,
    reorderHandle(page, "page-1.png"),
    reorderHandle(page, "page-2.png")
  );

  await expect
    .poll(() => pageOrder(page))
    .toEqual(["page-2.png", "page-1.png", "page-3.png", "page-4.png"]);
});

test("reorders the authors by their handles", async ({ page }) => {
  await openEditor(page, "build");
  await page.getByText("Publication details").tap();
  await page.getByLabel("Authors 1").fill("First");
  await page.getByRole("button", { exact: true, name: "Add" }).tap();
  await page.getByLabel("Authors 2").fill("Second");

  await swipe(page, reorderHandle(page, "First"), [{ x: 0, y: 50 }], 10);

  await expect(page.getByLabel("Authors 1")).toHaveValue("Second");
  await expect(page.getByLabel("Authors 2")).toHaveValue("First");
});

test("turns the preview pages with a swipe", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 3);
  await page.getByRole("button", { name: "Open in the comic viewer" }).tap();
  const viewer = page.getByRole("dialog", { name: "Untitled" });
  const firstPage = viewer.getByText("1 / 4", { exact: true });

  await expect(firstPage).toBeVisible();

  // The book binds on the right, so its next page comes in from the left.
  await swipe(page, viewer.getByLabel("Comic pages"), [{ x: 200, y: 0 }], 10);

  await expect(firstPage).toBeHidden();
});
