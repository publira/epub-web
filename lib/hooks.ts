import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { AppConfig } from "./config";

export type { AppConfig } from "./config";

/** The limits the server read from its environment for this page. */
export const AppConfigContext = createContext<AppConfig | null>(null);

export const useAppConfig = (): AppConfig => {
  const config = use(AppConfigContext);
  if (!config) {
    throw new Error("useAppConfig must be used within an AppConfigContext.");
  }

  return config;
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

/**
 * Keeps a value in the query parameter `key`, which is left out while the
 * value is the default. The page reads the parameter on the server and passes
 * it as `initialValue`, so the server and the browser render the same value.
 */
export const useSearchParamsState = <T extends string>(
  key: string,
  initialValue: T,
  defaultValue: T
): [T, (newValue: T) => void] => {
  const [state, setState] = useState<T>(initialValue);

  const setParamState = useCallback(
    (newValue: T) => {
      setState(newValue);

      const url = new URL(window.location.href);

      if (newValue === defaultValue) {
        url.searchParams.delete(key);
      } else {
        url.searchParams.set(key, newValue);
      }

      window.history.replaceState(window.history.state, "", url.toString());
    },
    [key, defaultValue]
  );

  return [state, setParamState];
};

export const useDrop = (
  onDropFiles: (files: readonly File[]) => void,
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
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (disabled) {
        return;
      }

      onDropFiles([...(event.dataTransfer.files ?? [])]);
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
