import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { png } from "../integration/fixtures";

/** Portrait images, with a landscape one at every third position. */
export const mixedImages = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    buffer: Buffer.from(index % 3 === 2 ? png(600, 400) : png(400, 600)),
    mimeType: "image/png",
    name: `page-${index + 1}.png`,
  }));

export const openEditor = async (page: Page, mode: "build" | "extract") => {
  // A file chosen before hydration would be lost.
  await page.goto(`/?lang=en&mode=${mode}`, { waitUntil: "networkidle" });
};

export const pageCards = (page: Page) => page.getByRole("article");

/** The names of the pages in the Build list, in order. */
export const pageOrder = (page: Page) =>
  pageCards(page).evaluateAll((cards) =>
    cards.map((card) => card.getAttribute("aria-label"))
  );

export const addImages = async (page: Page, count: number) => {
  await page
    .getByRole("button", { name: /^Image files/u })
    .setInputFiles(mixedImages(count));
  await expect(pageCards(page)).toHaveCount(count);
  // The page plan is complete once every image has been read.
  await expect(
    page.getByRole("button", { name: "Open in the comic viewer" })
  ).toBeEnabled();
};

/** The top edge of each page, which the pages of one row share. */
export const pageRows = (page: Page) =>
  pageCards(page).evaluateAll((cards) => [
    ...new Set(
      cards.map((card) => Math.round(card.getBoundingClientRect().top))
    ),
  ]);

export const insertBlankAfter = async (page: Page, name: string) => {
  await page.getByRole("button", { name: `Page settings for ${name}` }).click();
  await page
    .getByRole("button", { name: `Insert blank page after ${name}` })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Page settings" })
  ).toBeHidden();
};

export const reorderHandle = (page: Page, name: string) =>
  page.getByRole("button", { name: `Change the order of ${name}` });

export const expectNoHorizontalOverflow = async (page: Page) => {
  const { content, viewport } = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(content).toBeLessThanOrEqual(viewport);
};

/** Checks that a control can be scrolled into view with nothing on top. */
export const expectReachable = async (control: Locator) => {
  await control.scrollIntoViewIfNeeded();
  // Fractional positions keep the ratio of a whole control just below 1.
  await expect(control).toBeInViewport({ ratio: 0.99 });
  // A trial runs the hit test of a tap without tapping.
  await control.tap({ trial: true });
};

/** Checks the 24 × 24 CSS pixel minimum of WCAG 2.2 for every control. */
export const expectUsableTouchTargets = async (page: Page) => {
  const small = await page
    .locator("main")
    .locator("button, select, summary, label:has(input:not(.sr-only))")
    .evaluateAll((controls) =>
      controls
        .filter((control) => control.checkVisibility())
        .map((control) => {
          const { height, width } = control.getBoundingClientRect();
          return {
            name: control.getAttribute("aria-label") ?? control.textContent,
            height,
            width,
          };
        })
        .filter(({ height, width }) => height < 24 || width < 24)
    );
  expect(small).toEqual([]);
};
