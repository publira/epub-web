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
