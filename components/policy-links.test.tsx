// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "./i18n/locale-provider";
import { PolicyLinks } from "./policy-links";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

describe("policy links", () => {
  let showModal: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    showModal = vi.fn<(this: HTMLDialogElement) => void>(function showDialog(
      this: HTMLDialogElement
    ) {
      this.setAttribute("open", "");
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: showModal,
      writable: true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens the corresponding policy dialog", () => {
    render(
      <LocaleProvider locale="en">
        <PolicyLinks />
      </LocaleProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Terms of Use" }));
    expect(
      screen.getByRole("dialog", { name: "Terms of Use" }).hasAttribute("open")
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
    expect(
      screen
        .getByRole("dialog", { name: "Privacy Policy" })
        .hasAttribute("open")
    ).toBeTruthy();
    expect(showModal).toHaveBeenCalledTimes(2);
  });
});
