import { cn } from "cn";
import { useCallback, useState } from "react";

interface FilePickerProps extends Omit<React.ComponentProps<"input">, "type"> {
  ctaText: string;
  helperText?: string;
  onFileChange?: (file: File | null) => void;
  /** A drop also passes its transfer, readable until the handler awaits. */
  onFilesChange?: (files: File[], transfer?: DataTransfer) => void;
}

export const FilePicker = ({
  className,
  ctaText,
  helperText,
  onChange,
  onFileChange,
  onFilesChange,
  multiple,
  disabled,
  ...props
}: FilePickerProps) => {
  const [isDragOver, setIsDragOver] = useState(false);

  const applyFiles = useCallback(
    (files: File[], transfer?: DataTransfer) => {
      if (disabled) {
        return;
      }
      if (multiple) {
        onFilesChange?.(files, transfer);
        return;
      }

      onFileChange?.(files[0] ?? null);
    },
    [disabled, multiple, onFileChange, onFilesChange]
  );

  const handleChange = useCallback<React.ChangeEventHandler<HTMLInputElement>>(
    (event) => {
      onChange?.(event);
      applyFiles([...(event.target.files ?? [])]);
    },
    [applyFiles, onChange]
  );

  const handleDragEnter = useCallback<React.DragEventHandler<HTMLLabelElement>>(
    (event) => {
      event.preventDefault();
      if (!disabled) {
        setIsDragOver(true);
      }
    },
    [disabled]
  );

  const handleDragOver = useCallback<React.DragEventHandler<HTMLLabelElement>>(
    (event) => {
      event.preventDefault();
      if (!disabled && !isDragOver) {
        setIsDragOver(true);
      }
    },
    [disabled, isDragOver]
  );

  const handleDragLeave = useCallback<React.DragEventHandler<HTMLLabelElement>>(
    (event) => {
      event.preventDefault();
      const nextTarget = event.relatedTarget;
      if (nextTarget && event.currentTarget.contains(nextTarget as Node)) {
        return;
      }
      setIsDragOver(false);
    },
    []
  );

  const handleDrop = useCallback<React.DragEventHandler<HTMLLabelElement>>(
    (event) => {
      event.preventDefault();
      setIsDragOver(false);
      applyFiles([...(event.dataTransfer.files ?? [])], event.dataTransfer);
    },
    [applyFiles]
  );

  return (
    // Drag-and-drop target is intentionally a label wrapping the file input.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <label
      className={cn(
        "block w-full rounded-control border border-dashed border-input bg-card px-4 py-4 transition-colors duration-state ease-state",
        !disabled && "cursor-pointer hover:bg-muted",
        disabled && "cursor-not-allowed opacity-50",
        isDragOver && !disabled && "border-primary bg-accent ring-2 ring-ring",
        className
      )}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        className="sr-only"
        type="file"
        multiple={multiple}
        disabled={disabled}
        onChange={handleChange}
        {...props}
      />
      <span className="block text-sm font-medium text-primary">{ctaText}</span>
      {helperText ? (
        <span className="mt-1 block text-xs text-muted-foreground">
          {helperText}
        </span>
      ) : null}
    </label>
  );
};
