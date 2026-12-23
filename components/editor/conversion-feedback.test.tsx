// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { getAppConfig } from "#lib/config";
import { createDrafts } from "#lib/editor-drafts";
import { AppConfigContext } from "#lib/hooks";
import { localized } from "#lib/i18n";
import type { Mode } from "#lib/mode";
import { ApiError } from "#lib/mutations";
import type { Locale } from "#locales";

import {
  ConversionFeedback,
  useConversionFeedback,
} from "./conversion-feedback";
import { EditorStateProvider } from "./editor-state";

const config = Promise.resolve({ ...getAppConfig({}), maxPages: 7 });

const Feedback = ({ mode }: { mode: Mode }) => {
  const feedback = useConversionFeedback(mode);
  return (
    <>
      <button
        onClick={() =>
          feedback.setValidationError(localized("error.noImagesProvided"))
        }
        type="button"
        disabled={feedback.isClientValidationBlocked}
      >
        Validate
      </button>
      <button
        onClick={() => {
          feedback.setSuccess(localized("build.success", { size: "1 MiB" }));
          return feedback.reportError(new ApiError("page_limit_exceeded", ""));
        }}
        type="button"
      >
        Report
      </button>
      <button onClick={() => feedback.clearMessages()} type="button">
        Clear
      </button>
      <ConversionFeedback error={feedback.error} success={feedback.success} />
    </>
  );
};

const setup = () => {
  const drafts = createDrafts();
  const tree = (locale: Locale, mode: Mode) => (
    <AppConfigContext value={config}>
      <EditorStateProvider drafts={drafts}>
        <TestIntlProvider locale={locale}>
          <Feedback key={locale + mode} mode={mode} />
        </TestIntlProvider>
      </EditorStateProvider>
    </AppConfigContext>
  );
  const { container, rerender } = render(tree("en", "build"));
  return {
    container,
    navigate: (locale: Locale, mode: Mode) => rerender(tree(locale, mode)),
  };
};

describe(useConversionFeedback, () => {
  afterEach(cleanup);

  it("preserves each mode's feedback across remounts and announces it in the current locale", () => {
    const { navigate } = setup();

    act(() => screen.getByRole("button", { name: "Validate" }).click());

    expect(
      screen
        .getByText("Please select at least one image.")
        .getAttribute("aria-live")
    ).toBe("polite");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Validate" })
        .disabled
    ).toBeTruthy();

    navigate("en", "extract");

    expect(screen.queryByText("Please select at least one image.")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Validate" })
        .disabled
    ).toBeFalsy();

    navigate("ja", "build");

    expect(
      screen
        .getByText("画像を1枚以上選択してください。")
        .getAttribute("aria-live")
    ).toBe("polite");
  });

  it("announces the configured limit and clears both messages", async () => {
    const { container } = setup();
    const regions = () => [
      ...container.querySelectorAll('[aria-live="polite"]'),
    ];
    const mounted = regions();
    const [errorRegion, successRegion] = mounted;

    expect(regions().map((region) => region.textContent)).toStrictEqual([
      "",
      "",
    ]);

    act(() => screen.getByRole("button", { name: "Report" }).click());

    await expect(screen.findByText(/7 pages/u)).resolves.toBe(errorRegion);
    expect(screen.getByText(/1 MiB/u)).toBe(successRegion);

    act(() => screen.getByRole("button", { name: "Clear" }).click());

    expect(
      regions().every((region, index) => region === mounted[index])
    ).toBeTruthy();
    expect(regions().map((region) => region.textContent)).toStrictEqual([
      "",
      "",
    ]);
  });
});
