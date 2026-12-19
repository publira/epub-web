import type { DndContextProps, UniqueIdentifier } from "@dnd-kit/core";

import { useClientMessages } from "#components/i18n/client-messages";

export const useSortableAccessibility = (
  items: readonly { id: string; name: string }[]
): DndContextProps["accessibility"] => {
  const t = useClientMessages();
  const positionOf = (id: UniqueIdentifier) =>
    items.findIndex((item) => item.id === id) + 1;

  const describePosition = (
    key: "drag.dragging" | "drag.dropped",
    name: string,
    position: number
  ) => t(key, { name, position, total: items.length });

  return {
    screenReaderInstructions: { draggable: t("drag.instructions") },
    announcements: {
      onDragStart({ active }) {
        const position = positionOf(active.id);
        const item = items[position - 1];
        return item && describePosition("drag.dragging", item.name, position);
      },
      onDragOver({ active, over }) {
        const item = items[positionOf(active.id) - 1];
        if (item) {
          const position = over ? positionOf(over.id) : 0;
          return position
            ? describePosition("drag.dragging", item.name, position)
            : t("drag.outside", { name: item.name });
        }
      },
      onDragEnd({ active, over }) {
        const original = positionOf(active.id);
        const item = items[original - 1];
        if (item) {
          const position = over ? positionOf(over.id) : 0;
          return position && position !== original
            ? describePosition("drag.dropped", item.name, position)
            : t("drag.unchanged", { name: item.name });
        }
      },
      onDragCancel({ active }) {
        const item = items[positionOf(active.id) - 1];
        return item && t("drag.canceled", { name: item.name });
      },
    },
  };
};
