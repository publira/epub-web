// @vitest-environment jsdom
import { setTimeout } from "node:timers/promises";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";

import { AddableSortableTextFields } from "./addable-sortable-text-fields";
import type { SortableTextFieldItem } from "./addable-sortable-text-fields";

const renderFieldsToString = () =>
  renderToString(
    <TestIntlProvider>
      <AddableSortableTextFields
        addButtonLabel="Add"
        items={[{ id: "author-a", value: "Alice" }]}
        label="Authors"
        onAdd={vi.fn<() => void>()}
        onChange={vi.fn<(id: string, value: string) => void>()}
        onRemove={vi.fn<(id: string) => void>()}
        onReorder={vi.fn<(items: { id: string; value: string }[]) => void>()}
      />
    </TestIntlProvider>
  );

describe("sortable text fields", () => {
  afterEach(() => {
    cleanup();
  });

  it("forwards add, edit, and remove actions with the correct item id", () => {
    const onAdd = vi.fn<() => void>();
    const onChange = vi.fn<(id: string, value: string) => void>();
    const onRemove = vi.fn<(id: string) => void>();

    render(
      <AddableSortableTextFields
        addButtonLabel="Add"
        items={[
          { id: "author-a", value: "Alice" },
          { id: "author-b", value: "Bob" },
        ]}
        label="Authors"
        onAdd={onAdd}
        onChange={onChange}
        onRemove={onRemove}
        onReorder={vi.fn<(items: { id: string; value: string }[]) => void>()}
      />,
      { wrapper: TestIntlProvider }
    );

    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByDisplayValue("Alice"), {
      target: { value: "Alice Cooper" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove Bob" }));

    expect(onAdd).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith("author-a", "Alice Cooper");
    expect(onRemove).toHaveBeenCalledWith("author-b");
  });

  it("names an empty row by its position", () => {
    render(
      <AddableSortableTextFields
        addButtonLabel="Add"
        items={[
          { id: "author-a", value: "Alice" },
          { id: "author-b", value: "" },
        ]}
        label="Authors"
        onAdd={vi.fn<() => void>()}
        onChange={vi.fn<(id: string, value: string) => void>()}
        onRemove={vi.fn<(id: string) => void>()}
        onReorder={vi.fn<(items: { id: string; value: string }[]) => void>()}
      />,
      { wrapper: TestIntlProvider }
    );

    expect(screen.getByRole("button", { name: "Remove Item 2" })).toBeTruthy();
  });

  it("announces keyboard reordering and the destination in Japanese", async () => {
    const onReorder = vi.fn<(items: SortableTextFieldItem[]) => void>();
    const items = [
      { id: "author-a", value: "Alice" },
      { id: "author-b", value: "Bob" },
    ];
    render(
      <TestIntlProvider locale="ja">
        <AddableSortableTextFields
          addButtonLabel="Add"
          items={items}
          label="Authors"
          onAdd={vi.fn<() => void>()}
          onChange={vi.fn<(id: string, value: string) => void>()}
          onRemove={vi.fn<(id: string) => void>()}
          onReorder={onReorder}
        />
      </TestIntlProvider>
    );

    // Supply row geometry so the keyboard sensor can find the next row in jsdom.
    const alice = screen.getByRole("button", { name: "Alice の並び順を変更" });
    const bob = screen.getByRole("button", { name: "Bob の並び順を変更" });
    vi.spyOn(
      alice.parentElement as HTMLElement,
      "getBoundingClientRect"
    ).mockReturnValue(new DOMRect(0, 0, 100, 30));
    vi.spyOn(
      bob.parentElement as HTMLElement,
      "getBoundingClientRect"
    ).mockReturnValue(new DOMRect(0, 40, 100, 30));

    expect(alice.getAttribute("aria-describedby")).toBe(
      screen.getByText(/矢印キーで移動できます。/u).id
    );

    const live = screen.getByRole("status");
    fireEvent.keyDown(alice, { code: "Space" });

    expect(live.textContent).toBe("Alice を移動中です。2件中1番目です。");

    await act(() => setTimeout(0));
    fireEvent.keyDown(alice, { code: "ArrowDown" });

    expect(live.textContent).toBe("Alice を移動中です。2件中2番目です。");

    fireEvent.keyDown(alice, { code: "Enter" });

    expect(live.textContent).toBe("Alice を2件中2番目に移動しました。");
    expect(onReorder).toHaveBeenCalledWith([items[1], items[0]]);
  });

  it("follows the keys pressed before the pick-up has settled", () => {
    const onReorder = vi.fn<(items: SortableTextFieldItem[]) => void>();
    const items = [
      { id: "author-a", value: "Alice" },
      { id: "author-b", value: "Bob" },
    ];
    render(
      <AddableSortableTextFields
        addButtonLabel="Add"
        items={items}
        label="Authors"
        onAdd={vi.fn<() => void>()}
        onChange={vi.fn<(id: string, value: string) => void>()}
        onRemove={vi.fn<(id: string) => void>()}
        onReorder={onReorder}
      />,
      { wrapper: TestIntlProvider }
    );
    const [alice, bob] = ["Alice", "Bob"].map((name) =>
      screen.getByRole("button", { name: `Change the order of ${name}` })
    );
    for (const [index, handle] of [alice, bob].entries()) {
      vi.spyOn(
        handle.parentElement as HTMLElement,
        "getBoundingClientRect"
      ).mockReturnValue(new DOMRect(0, index * 40, 100, 30));
    }

    // No timer runs in between, as when the browser has the keys queued.
    fireEvent.keyDown(alice, { code: "Space" });
    fireEvent.keyDown(alice, { code: "ArrowDown" });

    expect(screen.getByRole("status").textContent).toBe(
      "Dragging Alice. Position 2 of 2."
    );

    fireEvent.keyDown(alice, { code: "Space" });

    expect(onReorder).toHaveBeenCalledExactlyOnceWith([items[1], items[0]]);
  });

  it("disables structural actions while a field group is disabled", () => {
    render(
      <AddableSortableTextFields
        addButtonLabel="Add"
        disabled
        items={[{ id: "author-a", value: "Alice" }]}
        label="Authors"
        onAdd={vi.fn<() => void>()}
        onChange={vi.fn<(id: string, value: string) => void>()}
        onRemove={vi.fn<(id: string) => void>()}
        onReorder={vi.fn<(items: { id: string; value: string }[]) => void>()}
      />,
      { wrapper: TestIntlProvider }
    );

    expect(
      screen.getByRole("button", { name: "Add" }).hasAttribute("disabled")
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Remove Alice" })
        .hasAttribute("disabled")
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Change the order of Alice" })
        .hasAttribute("disabled")
    ).toBeTruthy();
  });

  it("renders the same HTML on every server render, so it hydrates", () => {
    expect(renderFieldsToString()).toBe(renderFieldsToString());
  });
});
