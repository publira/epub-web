"use client";

import {
  createContext,
  use,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ReactNode, SetStateAction } from "react";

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

const useDrafts = (): Drafts => {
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

/**
 * Keeps a TanStack form's values in the drafts while it is shown, and takes
 * them back whenever it is shown again.
 */
export const useFormDraft = <T,>(key: string, form: DraftForm<T>) => {
  const drafts = useDrafts();

  useEffect(() => {
    if (drafts.has(key)) {
      form.reset(drafts.get(key) as T, { keepDefaultValues: true });
    }
    const subscription = form.store.subscribe(() => {
      drafts.set(key, form.state.values);
    });
    return () => subscription.unsubscribe();
  }, [drafts, form, key]);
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
