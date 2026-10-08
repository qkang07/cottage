import { describe, expect, it, vi } from 'vitest';

const workspaceMock = vi.hoisted(() => ({ readFileBytes: vi.fn(async () => new Uint8Array([1, 2, 3])), writeFileBytes: vi.fn() }));
const convert = vi.hoisted(() => vi.fn(async () => { throw new Error('WASM 资源不可用'); }));
vi.mock('../../workspace/FileSystemWorkspace', () => ({ workspace: workspaceMock }));
vi.mock('./wordOoxml', () => ({ wordSha256: vi.fn(async () => 'hash') }));
vi.mock('./libreOfficeWasm', () => ({ convertOfficeToPdf: convert }));
import { officeRelativePath, renderOfficeDocument } from './officeRender';

describe('office render boundaries', () => {
  it('rejects continuation of an old PPT revision before starting WASM', async () => {
    convert.mockClear();
    await expect(renderOfficeDocument({ path: 'slides.pptx', outputDir: 'qa', startPage: 21, expectedSha256: 'older-hash' })).rejects.toThrow('源文档已变化');
    expect(convert).not.toHaveBeenCalled();
  });
  it('honors cancellation before any file access', async () => {
    workspaceMock.readFileBytes.mockClear();
    const controller = new AbortController();
    controller.abort();
    await expect(renderOfficeDocument({ path: 'report.docx', outputDir: 'qa' }, controller.signal)).rejects.toThrow();
    expect(workspaceMock.readFileBytes).not.toHaveBeenCalled();
  });
  it('rejects absolute paths and traversal before reading or writing', () => {
    for (const path of ['../a', '/tmp/a', 'C:\\a', 'qa/../a', 'qa//a']) expect(() => officeRelativePath(path)).toThrow();
    expect(officeRelativePath('qa\\pages')).toBe('qa/pages');
  });

  it('uses browser conversion without a service and preserves its failure', async () => {
    await expect(renderOfficeDocument({ path: 'report.docx', outputDir: 'qa' })).rejects.toThrow('WASM 资源不可用');
    expect(convert).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 'docx', undefined);
    expect(workspaceMock.writeFileBytes).not.toHaveBeenCalled();
  });
});
