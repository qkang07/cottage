import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilePreview } from '../workspace/previewKind';

const fs = vi.hoisted(() => ({
  readFileForPreview: vi.fn<(path: string) => Promise<FilePreview>>(),
  writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
  close: vi.fn(),
  rootHandle: {},
  isOpen: true,
  onDidChange: vi.fn(),
  onDidStorageUsageChange: vi.fn(),
}));
vi.mock('../workspace/FileSystemWorkspace', () => ({
  workspace: fs,
  formatWorkspaceFsError: (error: unknown) => error instanceof Error ? error.message : String(error),
}));
vi.mock('../config/store', () => ({ getCottageConfig: () => ({}) }));
vi.mock('../config/cottageStorage', () => ({ loadCottageConfigFromWorkspace: vi.fn() }));
vi.mock('../history/autoCheckpoint', () => ({ initHistory: vi.fn(), trackManualEdit: vi.fn() }));
vi.mock('../domains/coding/indexBackground', () => ({ scheduleBackgroundSymbolIndex: vi.fn() }));
vi.mock('../workspace/crawlerHost', () => ({ startCrawler: vi.fn(), stopCrawler: vi.fn() }));
vi.mock('../workspace/dirChildrenCache', () => ({ clearDirChildrenCache: vi.fn() }));
vi.mock('../workspace/VirtualWorkspace', () => ({
  getVirtualWorkspaceUsage: async () => 0,
  openVirtualDirectoryHandle: vi.fn(),
  resetVirtualWorkspace: vi.fn(),
  VIRTUAL_WORKSPACE_ID: 'virtual',
}));
vi.mock('../workspace/workspacePersistence', () => ({
  getLastWorkspaceId: () => 'workspace-a',
  readRecentWorkspaces: () => [],
  loadLastDirectoryHandle: vi.fn(),
  loadRecentDirectoryHandle: vi.fn(),
  forgetRecentWorkspace: vi.fn(),
  rememberWorkspace: vi.fn(),
  setRecentWorkspaceAlias: vi.fn(),
  touchRecentWorkspace: vi.fn(),
  setLastWorkspaceId: vi.fn(),
}));

import { useWorkspaceStore } from './workspace';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  setActivePinia(createPinia());
  fs.readFileForPreview.mockReset().mockImplementation(async (path) => ({ kind: 'text', content: path }));
  fs.writeFile.mockReset().mockResolvedValue(undefined);
  fs.close.mockReset();
});

describe('preview reads and editor drafts', () => {
  it('ignores a slow response after selecting another file', async () => {
    const slow = deferred<FilePreview>();
    const started = deferred<void>();
    fs.readFileForPreview.mockImplementationOnce(() => { started.resolve(); return slow.promise; });
    const store = useWorkspaceStore();
    const openingA = store.selectFile('a.txt');
    await started.promise;
    await store.selectFile('b.txt');
    slow.resolve({ kind: 'text', content: 'late A' });
    expect(await openingA).toBe(false);
    expect(store.selectedPath).toBe('b.txt');
    expect(store.previewContent).toBe('b.txt');
    expect(store.previewLoading).toBe(false);
  });

  it('does not restore a preview after it has been closed', async () => {
    const slow = deferred<FilePreview>();
    const started = deferred<void>();
    fs.readFileForPreview.mockImplementationOnce(() => { started.resolve(); return slow.promise; });
    const store = useWorkspaceStore();
    const opening = store.selectFile('a.txt');
    await started.promise;
    await store.clearPreview();
    slow.resolve({ kind: 'text', content: 'late A' });
    await opening;
    expect(store.selectedPath).toBeNull();
    expect(store.previewContent).toBeNull();
  });

  it('preserves a draft when navigation or closing the workspace is cancelled', async () => {
    const store = useWorkspaceStore();
    await store.selectFile('a.txt');
    store.updatePreviewDraft('unsaved');
    const navigation = store.selectFile('b.txt');
    await store.resolvePreviewLeave('cancel');
    expect(await navigation).toBe(false);
    const closing = store.closeWorkspace();
    await store.resolvePreviewLeave('cancel');
    expect(await closing).toBe(false);
    expect(fs.close).not.toHaveBeenCalled();
    expect(store.selectedPath).toBe('a.txt');
    expect(store.previewContent).toBe('unsaved');
    expect(store.previewDirty).toBe(true);
  });

  it('keeps edits made while saving marked as unsaved', async () => {
    const write = deferred<void>();
    fs.writeFile.mockReturnValueOnce(write.promise);
    const store = useWorkspaceStore();
    await store.selectFile('a.txt');
    store.updatePreviewDraft('version A');
    const saving = store.savePreview();
    store.updatePreviewDraft('version B');
    write.resolve();
    await saving;
    expect(fs.writeFile).toHaveBeenCalledWith('a.txt', 'version A');
    expect(store.previewContent).toBe('version B');
    expect(store.previewDirty).toBe(true);
    await store.savePreview();
    expect(fs.writeFile).toHaveBeenLastCalledWith('a.txt', 'version B');
    expect(store.previewDirty).toBe(false);
  });

  it('keeps the leave dialog and draft after a failed save, allowing retry', async () => {
    const store = useWorkspaceStore();
    await store.selectFile('a.txt');
    store.updatePreviewDraft('unsaved');
    fs.writeFile.mockRejectedValueOnce(new Error('permission denied'));
    const navigation = store.selectFile('b.txt');
    await store.resolvePreviewLeave('save');
    expect(store.previewLeaveRequest?.path).toBe('a.txt');
    expect(store.previewSaveError).toBe('permission denied');
    expect(store.previewContent).toBe('unsaved');
    await store.resolvePreviewLeave('save');
    expect(await navigation).toBe(true);
    expect(fs.writeFile).toHaveBeenLastCalledWith('a.txt', 'unsaved');
    expect(store.selectedPath).toBe('b.txt');
  });

  it('preserves an active draft during an Agent refresh of the same file', async () => {
    const store = useWorkspaceStore();
    await store.selectFile('a.txt');
    store.updatePreviewDraft('unsaved');
    await store.selectFile('a.txt');
    expect(fs.readFileForPreview).toHaveBeenCalledTimes(1);
    expect(store.previewContent).toBe('unsaved');
    expect(store.previewLeaveRequest).toBeNull();
  });
});
