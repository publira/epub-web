"use client";

import {
  createContext,
  use,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ReactNode, SetStateAction } from "react";

import { UploadQueue } from "#lib/uploads";
import type { UploadMode, UploadSource } from "#lib/uploads";

/** Values that outlive the forms showing them. */
export interface Drafts {
  get: (key: string) => unknown;
  has: (key: string) => boolean;
  set: (key: string, value: unknown) => void;
  subscribe: (listener: () => void) => () => void;
}

export const createDrafts = (): Drafts => {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();

  return {
    get: (key) => values.get(key),
    has: (key) => values.has(key),
    set: (key, value) => {
      values.set(key, value);
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

const DraftsContext = createContext<Drafts | null>(null);

// Next.js mounts the forms again under another [locale] segment, and shows a
// page it kept hidden as it was, so the forms read their state from here.
// Only the browser writes to it, from events and effects.
const pageDrafts = createDrafts();

interface EditorStateProviderProps {
  children: ReactNode;
  /** Where the drafts live, the browser's own by default. */
  drafts?: Drafts;
}

/** Keeps the forms' state across mode and language switches. */
export const EditorStateProvider = ({
  children,
  drafts,
}: EditorStateProviderProps) => (
  <DraftsContext value={drafts ?? pageDrafts}>{children}</DraftsContext>
);

export const useDrafts = (): Drafts => {
  const local = useRef<Drafts | null>(null);
  const drafts = use(DraftsContext);
  if (drafts) {
    return drafts;
  }
  local.current ??= createDrafts();
  return local.current;
};

const unset = Symbol("unset");

/** `useState`, shared by every instance of the form through the drafts. */
export const useDraftState = <T,>(
  key: string,
  initialValue: T
): [T, (value: SetStateAction<T>) => void] => {
  const drafts = useDrafts();
  // The snapshot leaves out the initial value, which can be a new object on
  // each render, such as `[]`, and would never settle.
  const snapshot = () => (drafts.has(key) ? drafts.get(key) : unset);
  const stored = useSyncExternalStore(drafts.subscribe, snapshot, () => unset);
  const read = (): T =>
    drafts.has(key) ? (drafts.get(key) as T) : initialValue;
  const value = stored === unset ? initialValue : (stored as T);

  const setValue = (next: SetStateAction<T>) => {
    drafts.set(
      key,
      typeof next === "function" ? (next as (prev: T) => T)(read()) : next
    );
  };

  return [value, setValue];
};

interface DraftForm<T> {
  reset: (values: T, opts: { keepDefaultValues: boolean }) => void;
  state: { values: T };
  store: { subscribe: (listener: () => void) => { unsubscribe: () => void } };
}

/** The values of a form, wherever it is shown. */
export interface FormDraft<T> {
  read: () => T;
  /** Writes values that the form shown at the time takes on. */
  write: (values: T) => void;
}

/**
 * Keeps a TanStack form's values in the drafts while it is shown, takes them
 * back whenever it is shown again, and follows values written to the drafts
 * meanwhile, such as those a handler of an earlier instance writes after a
 * language switch.
 */
export const useFormDraft = <T,>(
  key: string,
  form: DraftForm<T>
): FormDraft<T> => {
  const drafts = useDrafts();

  useEffect(() => {
    if (drafts.has(key)) {
      form.reset(drafts.get(key) as T, { keepDefaultValues: true });
    }
    const subscription = form.store.subscribe(() => {
      drafts.set(key, form.state.values);
    });
    // The form's own values come back as the same object and are skipped.
    const unsubscribe = drafts.subscribe(() => {
      if (drafts.has(key) && drafts.get(key) !== form.state.values) {
        form.reset(drafts.get(key) as T, { keepDefaultValues: true });
      }
    });
    return () => {
      subscription.unsubscribe();
      unsubscribe();
    };
  }, [drafts, form, key]);

  return {
    read: () => (drafts.has(key) ? (drafts.get(key) as T) : form.state.values),
    write: (values) => {
      drafts.set(key, values);
    },
  };
};

/**
 * Orders the selections of a form across a language switch: `select` marks a
 * new one and returns whether it is still the latest, so a handler that
 * awaited something leaves a newer selection alone.
 */
export const useSelectionOrder = (key: string): (() => () => boolean) => {
  const drafts = useDrafts();

  return () => {
    const selection = Symbol(key);
    drafts.set(key, selection);
    return () => drafts.get(key) === selection;
  };
};

/**
 * Runs a task with a flag set, such as a request the forms share across a
 * language switch, and clears the flag however it ends.
 */
export const whileRunning = async (
  setRunning: (running: boolean) => void,
  task: () => Promise<void>
): Promise<void> => {
  setRunning(true);
  try {
    await task();
  } finally {
    setRunning(false);
  }
};

const noUploadQueue = () => null;

/** Shares the queue across remounts. Only file selection creates a project. */
export const useDraftUploads = (mode: UploadMode) => {
  const drafts = useDrafts();
  const key = `${mode}.uploads`;
  const read = () => (drafts.get(key) as UploadQueue | undefined) ?? null;
  const queue = useSyncExternalStore(drafts.subscribe, read, noUploadQueue);

  return {
    queue,
    read,
    sync: (
      files: readonly UploadSource[],
      prepare: (file: File) => Promise<File>
    ) => {
      let current = read();
      if (!current && files.length > 0) {
        current = new UploadQueue(mode);
        drafts.set(key, current);
      }
      current?.sync(files, prepare);
      return current;
    },
  };
};
