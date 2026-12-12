// One flag per process, shared by every module graph that imports this file.
const state = globalThis as typeof globalThis & {
  __epubWebShuttingDown?: boolean;
};

export const isReady = (): boolean => state.__epubWebShuttingDown !== true;

export const markShuttingDown = () => {
  state.__epubWebShuttingDown = true;
};
