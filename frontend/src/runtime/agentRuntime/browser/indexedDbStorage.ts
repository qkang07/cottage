import { createWebLockRunner, type BrowserRuntimeStorage } from './storage';

export class IndexedDbRuntimeStorage implements BrowserRuntimeStorage {
  private readonly lock = createWebLockRunner();
  private readonly database: Promise<IDBDatabase>;

  constructor(databaseName = 'open-cottage-runtime-v1') {
    this.database = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async readText(path: string): Promise<string | null> {
    return this.request<string | undefined>('readonly', (store) => store.get(path))
      .then((value) => value ?? null);
  }

  async writeText(path: string, value: string): Promise<void> {
    await this.request('readwrite', (store) => store.put(value, path));
  }

  async listFiles(prefix: string): Promise<string[]> {
    const keys = await this.request<IDBValidKey[]>('readonly', (store) => store.getAllKeys());
    const normalized = prefix ? `${prefix.replace(/\/$/, '')}/` : '';
    return keys
      .filter((key): key is string => typeof key === 'string')
      .filter((key) => !normalized || key === prefix || key.startsWith(normalized))
      .sort();
  }

  withLock<T>(name: string, task: () => Promise<T>): Promise<T> {
    return this.lock(name, task);
  }

  private async request<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const database = await this.database;
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction('files', mode);
      const request = action(transaction.objectStore('files'));
      let result!: T;
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
      transaction.oncomplete = () => resolve(result);
    });
  }
}
