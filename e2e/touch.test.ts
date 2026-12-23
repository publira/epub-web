import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import {
  addImages,
  openEditor,
  pageCards,
  pageOrder,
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

const initialOrder = ["page-1.png", "page-2.png", "page-3.png", "page-4.png"];

test("scrolls the page list with a flick and keeps the order", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 8);
  const first = pageCards(page).first();
  const left = async () => {
    const { x } = await position(first);
    return x;
  };
  const before = await left();

  await swipe(page, reorderHandle(page, "page-2.png"), [{ x: -150, y: 0 }], 3);

  await expect.poll(left).toBeLessThan(before - 50);
  expect(await pageOrder(page)).toEqual(
    Array.from({ length: 8 }, (_, index) => `page-${index + 1}.png`)
  );
});

test("scrolls the document from the page list and keeps the order", async ({
  page,
}) => {
  await openEditor(page, "build");
  await addImages(page, 4);
  const handle = reorderHandle(page, "page-2.png");
  await handle.scrollIntoViewIfNeeded();
  const top = async () => {
    const { y } = await position(handle);
    return y;
  };
  const before = await top();

  await swipe(page, handle, [{ x: 0, y: -100 }], 10);

  // Only what follows is expected to fail.
  test.fail(true, "https://github.com/publira/epub-web/issues/791");

  await expect.poll(top).toBeLessThan(before - 50);
  expect(await pageOrder(page)).toEqual(initialOrder);
});

test("reorders a page dragged out of the list", async ({ page }) => {
  await openEditor(page, "build");
  await addImages(page, 4);

  // A sideways drag is canceled, so the finger has to leave the row first.
  // Update the gesture along with https://github.com/publira/epub-web/issues/791
  await swipe(
    page,
    reorderHandle(page, "page-2.png"),
    [
      { x: 0, y: 20 },
      { x: -140, y: 0 },
    ],
    10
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
