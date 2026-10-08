import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { cottageTool } from './tool';

describe('Cottage tool input validation', () => {
  it('rejects unknown root parameters with an actionable error', async () => {
    const func = vi.fn(async () => ({ ok: true }));
    const tool = cottageTool(func, {
      name: 'readFile',
      description: 'read',
      schema: z.object({ path: z.string() }),
    });

    await expect(
      tool.invoke({ path: 'README.md', file_path: 'wrong.md' }),
    ).rejects.toThrow(/schema 未声明的参数 "file_path"/);
    await expect(
      tool.invoke({ path: 'README.md', file_path: 'wrong.md' }),
    ).rejects.toThrow(/不要原样重试/);
    expect(func).not.toHaveBeenCalled();
  });

  it('reports the field path and expected type for missing parameters', async () => {
    const tool = cottageTool(async () => ({ ok: true }), {
      name: 'writeFile',
      description: 'write',
      schema: z.object({
        path: z.string(),
        content: z.string(),
      }),
    });

    await expect(tool.invoke({ path: 'a.txt' })).rejects.toThrow(
      /content：缺少必填参数，应为字符串/,
    );
    await expect(tool.invoke({ path: 'a.txt' })).rejects.toThrow(
      /顶层允许字段：path、content/,
    );
  });

  it('rejects unknown nested parameters instead of silently stripping them', async () => {
    const func = vi.fn(async (args) => args);
    const tool = cottageTool(func, {
      name: 'editFile',
      description: 'edit',
      schema: z.object({
        path: z.string(),
        edit: z.object({ search: z.string(), replace: z.string() }),
      }),
    });

    await expect(
      tool.invoke({
        path: 'a.txt',
        edit: { search: 'a', replace: 'b', replace_all: true },
      }),
    ).rejects.toThrow(/edit\.replace_all/);
    expect(func).not.toHaveBeenCalled();
  });
});
