export const mapConcurrent = async <T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = Array.from({ length: items.length });
  let currentIndex = 0;

  const worker = async () => {
    while (currentIndex < items.length) {
      const index = currentIndex;
      currentIndex += 1;
      results[index] = await fn(items[index]); // oxlint-disable-line eslint/no-await-in-loop -- sequential work-stealing worker
    }
  };

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker()
  );

  await Promise.all(workers);

  return results;
};

/** Runs at most `getLimit()` tasks at once, across all callers of the result. */
export const createLimiter = (getLimit: () => number) => {
  let active = 0;
  const waiting: (() => void)[] = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= getLimit()) {
      const slot = Promise.withResolvers<undefined>();
      waiting.push(() => slot.resolve(undefined));
      await slot.promise;
    } else {
      active += 1;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next(); // oxlint-disable-line node/callback-return -- transfer the slot even when the task throws
      } else {
        active -= 1;
      }
    }
  };
};

export const getSafeImageConcurrency = (): number => {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return 1;
  }

  const isMobile = /iPhone|iPad|iPod|Android/iu.test(navigator.userAgent);
  if (isMobile) {
    return 1;
  }

  const cores = navigator.hardwareConcurrency || 2;

  return Math.min(cores, 4);
};
