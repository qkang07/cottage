import { createWebLockRunner, type BrowserRuntimeStorage } from './storage';

export class FileSystemRuntimeStorage implements BrowserRuntimeStorage {
  private readonly lock = createWebLockRunner();

  /** The handle must point at the workspace's `.cottage` directory. */
  constructor(private readonly cottageRoot: FileSystemDirectoryHandle) {}

  async readText(path: string): Promise<string | null> {
    try {
      const { directory, name } = await this.resolveParent(path, false);
      if (!directory) return null;
      return await (await (await directory.getFileHandle(name)).getFile()).text();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return null;
      throw error;
    }
  }

  async writeText(path: string, value: string): Promise<void> {
    const { directory, name } = await this.resolveParent(path, true);
    if (!directory) throw new Error(`Cannot create runtime directory for ${path}`);
    const writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
    await writable.write(value);
    await writable.close();
  }

  async listFiles(prefix: string): Promise<string[]> {
    const parts = this.parts(prefix);
    let directory = this.cottageRoot;
    try {
      for (const part of parts) directory = await directory.getDirectoryHandle(part);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return [];
      throw error;
    }
    const files: string[] = [];
    const visit = async (current: FileSystemDirectoryHandle, base: string): Promise<void> => {
      for await (const [name, handle] of current.entries()) {
        const path = base ? `${base}/${name}` : name;
        if (handle.kind === 'directory') await visit(handle as FileSystemDirectoryHandle, path);
        else files.push(path);
      }
    };
    await visit(directory, parts.join('/'));
    return files.sort();
  }

  withLock<T>(name: string, task: () => Promise<T>): Promise<T> {
    return this.lock(name, task);
  }

  private async resolveParent(path: string, create: boolean) {
    const parts = this.parts(path);
    const name = parts.pop();
    if (!name) throw new Error(`Invalid runtime path: ${path}`);
    let directory = this.cottageRoot;
    for (const part of parts) {
      try {
        directory = await directory.getDirectoryHandle(part, create ? { create: true } : undefined);
      } catch (error) {
        if (!create && error instanceof DOMException && error.name === 'NotFoundError') {
          return { directory: null, name };
        }
        throw error;
      }
    }
    return { directory, name };
  }

  private parts(path: string): string[] {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.some((part) => part === '.' || part === '..')) {
      throw new Error(`Runtime path escapes .cottage: ${path}`);
    }
    return parts;
  }
}
