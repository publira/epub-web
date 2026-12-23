import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import type { AppConfig } from "./config";
import type { AppIntl } from "./i18n";

export type { AppConfig } from "./config";

/**
 * The limits the server reads from its environment for each request, which
 * arrive after the prerendered page.
 */
export const AppConfigContext = createContext<Promise<AppConfig> | null>(null);

/** The limits for event handlers and callbacks, which await them. */
export const useAppConfigPromise = (): Promise<AppConfig> => {
  const config = use(AppConfigContext);
  if (!config) {
    throw new Error(
      "useAppConfigPromise must be used within an AppConfigContext."
    );
  }

  return config;
};

/** The limits for rendering, which suspends until they arrive. */
export const useAppConfig = (): AppConfig => use(useAppConfigPromise());

/** The page's translator and formatter, which a `LocalizedText` takes. */
export const useAppIntl = (): AppIntl => {
  const t = useClientMessages();
  return { locale: t.locale, t };
};

let scrollLockCount = 0;

const syncBodyScroll = () => {
  document.body.style.overflow = scrollLockCount > 0 ? "hidden" : "";
};

const lockScroll = () => {
  scrollLockCount += 1;
  syncBodyScroll();
};

const unlockScroll = () => {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  syncBodyScroll();
};

export const useDrop = (
  /** The transfer is only readable until the handler first awaits. */
  onDropFiles: (files: readonly File[], transfer: DataTransfer) => void,
  disabled = false
): {
  isDragOver: boolean;
  dragProps: {
    onDragEnter: React.DragEventHandler<HTMLDivElement>;
    onDragLeave: React.DragEventHandler<HTMLDivElement>;
    onDragOver: React.DragEventHandler<HTMLDivElement>;
    onDrop: React.DragEventHandler<HTMLDivElement>;
  };
} => {
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const onDragOver = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (event) => {
      event.preventDefault();
      if (disabled) {
        return;
      }

      if (!isDragOver) {
        setIsDragOver(true);
      }
    },
    [disabled, isDragOver]
  );

  const onDragEnter = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (event) => {
      event.preventDefault();
      if (disabled) {
        return;
      }

      dragDepthRef.current += 1;
      if (!isDragOver) {
        setIsDragOver(true);
      }
    },
    [disabled, isDragOver]
  );

  const onDragLeave = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (event) => {
      event.preventDefault();
      if (disabled) {
        return;
      }

      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    },
    [disabled]
  );

  const onDrop = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (event) => {
      const handled = event.defaultPrevented;
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (disabled || handled) {
        return;
      }

      onDropFiles([...(event.dataTransfer.files ?? [])], event.dataTransfer);
    },
    [disabled, onDropFiles]
  );

  useEffect(() => {
    if (!disabled) {
      return;
    }
    dragDepthRef.current = 0;
    setIsDragOver(false);
  }, [disabled]);

  return {
    dragProps: {
      onDragEnter,
      onDragLeave,
      onDragOver,
      onDrop,
    },
    isDragOver,
  };
};

interface ImageDimensionTarget {
  key: string;
  blob: Blob;
}

export const useImageDimensions = (
  targets: readonly ImageDimensionTarget[]
): Record<string, string> => {
  const [dimensions, setDimensions] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;

    if (targets.length === 0) {
      setDimensions({});
      return;
    }

    const loadDimensions = async () => {
      const next: Record<string, string> = {};

      for (const target of targets) {
        try {
          const bitmap = await createImageBitmap(target.blob);
          next[target.key] = `${bitmap.width}x${bitmap.height}`;
          bitmap.close();
        } catch {
          next[target.key] = "-";
        }
      }

      if (!cancelled) {
        setDimensions(next);
      }
    };

    loadDimensions();

    return () => {
      cancelled = true;
    };
  }, [targets]);

  return dimensions;
};

export const useDialogScrollLock = (
  dialogRef: React.RefObject<HTMLDialogElement | null>
) => {
  const isLockedRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;

    if (dialog === null) {
      return;
    }

    isLockedRef.current = false;

    const syncDialogLock = () => {
      if (dialog.open === isLockedRef.current) {
        return;
      }

      if (dialog.open) {
        lockScroll();
      } else {
        unlockScroll();
      }

      isLockedRef.current = dialog.open;
    };

    const observer = new MutationObserver(syncDialogLock);
    observer.observe(dialog, {
      attributeFilter: ["open"],
      attributes: true,
    });

    syncDialogLock();

    return () => {
      observer.disconnect();

      if (isLockedRef.current) {
        unlockScroll();
      }
    };
  }, [dialogRef]);
};
