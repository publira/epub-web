import { describe, expect, it } from "vitest";

import { createCBZ } from "./cbz";
import { unzipAsync } from "./zip";

const page = (content: string, mimeType: string) => ({
  blob: new Blob([content]),
  mimeType,
});

describe(createCBZ, () => {
  it("numbers the pages in order with an extension of their type", async () => {
    const pages = [
      page("jpeg", "image/jpeg"),
      page("png", "image/png"),
      page("gif", "image/gif"),
      page("webp", "image/webp"),
    ];
    const archive = await createCBZ(pages);

    expect(archive.type).toBe("application/vnd.comicbook+zip");

    const entries = Object.entries(await unzipAsync(await archive.bytes()));

    expect(
      entries.map(([name, data]) => [name, new TextDecoder().decode(data)])
    ).toStrictEqual([
      ["001.jpg", "jpeg"],
      ["002.png", "png"],
      ["003.gif", "gif"],
      ["004.webp", "webp"],
    ]);

    const again = await createCBZ(pages);

    await expect(again.bytes()).resolves.toStrictEqual(await archive.bytes());
  });

  it("keeps the names of a long book in order", async () => {
    const archive = await createCBZ(
      Array.from({ length: 1000 }, () => page("x", "image/png"))
    );
    const names = Object.keys(await unzipAsync(await archive.bytes()));

    expect(names[0]).toBe("0001.png");
    expect(names.at(-1)).toBe("1000.png");
    expect(names).toStrictEqual(names.toSorted());
  });

  it("rejects an image that comic readers cannot show", async () => {
    await expect(
      createCBZ([page("<svg/>", "image/svg+xml")])
    ).rejects.toMatchObject({ code: "invalid_image" });
  });
});
