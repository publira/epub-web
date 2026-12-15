// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { createDrafts } from "#lib/editor-drafts";

import { EditorStateProvider, useDraftState } from "./editor-state";

const Counter = () => {
  const [count, setCount] = useDraftState("count", 0);

  return (
    <button onClick={() => setCount((value) => value + 1)} type="button">
      {count}
    </button>
  );
};

describe(useDraftState, () => {
  afterEach(() => {
    cleanup();
  });

  it("restores the state when the component mounts again under the provider", () => {
    const drafts = createDrafts();
    const tree = (key: string) => (
      <EditorStateProvider drafts={drafts}>
        <Counter key={key} />
      </EditorStateProvider>
    );
    const { rerender } = render(tree("en"));

    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(screen.getByRole("button"));
    rerender(tree("ja"));

    expect(screen.getByRole("button").textContent).toBe("2");
  });

  it("shows a page Next.js kept hidden with the state entered since", () => {
    const drafts = createDrafts();
    const tree = (mode: "hidden" | "visible") => (
      <EditorStateProvider drafts={drafts}>
        <Activity mode={mode}>
          <Counter />
        </Activity>
        <Activity mode={mode === "hidden" ? "visible" : "hidden"}>
          <Counter />
        </Activity>
      </EditorStateProvider>
    );
    const { rerender } = render(tree("hidden"));

    fireEvent.click(screen.getByRole("button"));
    rerender(tree("visible"));

    expect(screen.getByRole("button").textContent).toBe("1");
  });

  it("starts from the initial state without a provider", () => {
    render(<Counter />);

    expect(screen.getByRole("button").textContent).toBe("0");
  });
});
