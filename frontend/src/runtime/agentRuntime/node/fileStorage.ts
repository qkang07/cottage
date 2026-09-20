import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';

const delay = (milliseconds: number): Promise<void> =>
  new Promise((done) => setTimeout(done, milliseconds));

export class NodeRuntimeFileStorage {
  readonly cottageRoot: string;

  constructor(workspaceRoot: string) {
    this.cottageRoot = resolve(workspaceRoot, '.cottage');
  }

  async readText(path: string): Promise<string | null> {
    try {
      return await readFile(this.resolveSafe(path), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeText(path: string, value: string): Promise<void> {
    const target = this.resolveSafe(path);
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, value, 'utf8');
    await rename(temporary, target);
  }

  async listFiles(prefix: string): Promise<string[]> {
    const root = this.resolveSafe(prefix);
    const found: string[] = [];
    const visit = async (directory: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await visit(path);
        else if (entry.isFile()) found.push(relative(this.cottageRoot, path).split(sep).join('/'));
      }
    };
    await visit(root);
    return found;
  }

  async withLock<T>(name: string, task: () => Promise<T>): Promise<T> {
    const lockPath = this.resolveSafe(`runtime/v1/locks/${encodeURIComponent(name)}.lock`);
    await mkdir(dirname(lockPath), { recursive: true });
    const deadline = Date.now() + 5_000;
    let handle: FileHandle | undefined;
    while (!handle) {
      try {
        handle = await open(lockPath, 'wx');
        await handle.writeFile(JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (await this.isAbandonedLock(lockPath)) {
          await rm(lockPath, { force: true });
          continue;
        }
        if (Date.now() >= deadline) throw error;
        await delay(25);
      }
    }
    try {
      return await task();
    } finally {
      await handle.close();
      await rm(lockPath, { force: true });
    }
  }

  private async isAbandonedLock(path: string): Promise<boolean> {
    try {
      const metadata = JSON.parse(await readFile(path, 'utf8')) as { pid?: number };
      if (typeof metadata.pid === 'number') {
        try {
          process.kill(metadata.pid, 0);
          return false;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EPERM') return false;
          if (code === 'ESRCH') return true;
        }
      }
      return Date.now() - (await stat(path)).mtimeMs > 30_000;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }

  private resolveSafe(path: string): string {
    const target = resolve(this.cottageRoot, ...path.split('/'));
    if (target !== this.cottageRoot && !target.startsWith(`${this.cottageRoot}${sep}`)) {
      throw new Error(`Runtime path escapes .cottage: ${path}`);
    }
    return target;
  }
}
