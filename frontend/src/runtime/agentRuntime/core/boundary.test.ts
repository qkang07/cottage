import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('Core static boundary', () => {
  it('does not import host frameworks or host APIs', async () => {
    const root = fileURLToPath(new URL('.', import.meta.url));
    const files = (await readdir(root)).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    const source = (await Promise.all(files.map((name) => readFile(join(root, name), 'utf8')))).join('\n');
    expect(source).not.toMatch(/from ['"](?:vue|pinia|node:)/);
    expect(source).not.toMatch(/\b(?:window|document|navigator|Worker|FileSystemHandle)\b/);
  });
});
