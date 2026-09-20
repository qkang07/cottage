export interface BrowserRuntimeStorage {
  readText(path: string): Promise<string | null>;
  writeText(path: string, value: string): Promise<void>;
  listFiles(prefix: string): Promise<string[]>;
  withLock<T>(name: string, task: () => Promise<T>): Promise<T>;
}

export function createWebLockRunner(): BrowserRuntimeStorage['withLock'] {
  const local = new Map<string, Promise<void>>();
  return async <T>(name: string, task: () => Promise<T>): Promise<T> => {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(`open-cottage:${name}`, task);
    }
    const previous = local.get(name) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => gate);
    local.set(name, queued);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (local.get(name) === queued) local.delete(name);
    }
  };
}
