import { DndContext, DragOverlay, closestCenter } from "@dnd-kit/core";
import type {
  DragEndEvent,
  DragStartEvent,
  SensorDescriptor,
  SensorOptions,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useId, useMemo } from "react";

import { ScrollRow } from "../ui/scroll-row";
import {
  ImagePreviewCard,
  SortableImagePreviewCard,
} from "./image-preview-cards";
import type { ImagePreview } from "./image-preview-cards";

interface SortableImagePreviewListProps {
  sensors: SensorDescriptor<SensorOptions>[];
  imagePreviews: ImagePreview[];
  activePreview: ImagePreview | null;
  isSubmitting: boolean;
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onRemoveImage: React.MouseEventHandler<HTMLButtonElement>;
}

export const SortableImagePreviewList = ({
  sensors,
  imagePreviews,
  activePreview,
  isSubmitting,
  onDragStart,
  onDragEnd,
  onRemoveImage,
}: SortableImagePreviewListProps) => {
  // Named for hydration, as in AddableSortableTextFields.
  const dndContextId = useId();
  const sortablePreviewIds = useMemo(
    () => imagePreviews.map((preview) => preview.id),
    [imagePreviews]
  );

  return (
    <DndContext
      id={dndContextId}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={sortablePreviewIds}
        strategy={horizontalListSortingStrategy}
      >
        <ScrollRow>
          {imagePreviews.map((preview) => (
            <SortableImagePreviewCard
              key={preview.id}
              preview={preview}
              disabled={isSubmitting}
              onRemove={onRemoveImage}
            />
          ))}
        </ScrollRow>
      </SortableContext>
      <DragOverlay>
        {activePreview !== null && <ImagePreviewCard preview={activePreview} />}
      </DragOverlay>
    </DndContext>
  );
};
