import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertOfficeToPdf } from './libreOfficeWasm';

vi.mock('./officePackageValidation', () => ({ validateOfficePackage: vi.fn(async () => {}) }));

describe('browser Office lifecycle', () => {
  let receive: (event: unknown) => void;
  let frame: { contentWindow: { postMessage: ReturnType<typeof vi.fn>; disposeOffice: ReturnType<typeof vi.fn> }; remove: ReturnType<typeof vi.fn> };
  const start = () => receive({ source: frame.contentWindow, origin: 'https://cottage.local', data: { type: 'office-host-ready' } });
  const settle = (data: Record<string, unknown>) => receive({ source: frame.contentWindow, origin: 'https://cottage.local', data: { id: frame.contentWindow.postMessage.mock.calls[0]![0].id, ...data } });
  beforeEach(() => {
    vi.useFakeTimers();
    frame = { contentWindow: { postMessage: vi.fn(), disposeOffice: vi.fn() }, remove: vi.fn() };
    vi.stubGlobal('window', {
      isSecureContext: true, crossOriginIsolated: true,
      addEventListener: (_name: string, listener: typeof receive) => { receive = listener; },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('location', { origin: 'https://cottage.local', href: 'https://cottage.local/' });
    vi.stubGlobal('document', { createElement: () => frame, body: { appendChild: vi.fn() } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('reports missing isolation before creating a runtime', async () => {
    Object.defineProperty(window, 'crossOriginIsolated', { value: false });
    await expect(convertOfficeToPdf(new Uint8Array([1]), 'docx')).rejects.toThrow('COOP');
  });
  it('rejects concurrent jobs and releases workers after cancellation', async () => {
    const controller = new AbortController();
    const job = convertOfficeToPdf(new Uint8Array([1]), 'pptx', controller.signal);
    const rejected = expect(job).rejects.toThrow('取消');
    await vi.advanceTimersByTimeAsync(0);
    await expect(convertOfficeToPdf(new Uint8Array([1]), 'docx')).rejects.toThrow('另一份');
    controller.abort();
    await rejected;
    expect(frame.contentWindow.disposeOffice).toHaveBeenCalledOnce();
    expect(frame.remove).toHaveBeenCalledOnce();
  });
  it('releases a hung runtime on timeout', async () => {
    const job = convertOfficeToPdf(new Uint8Array([1]), 'docx');
    const rejected = expect(job).rejects.toThrow('180 秒');
    await vi.advanceTimersByTimeAsync(180_000);
    await rejected;
    expect(frame.contentWindow.disposeOffice).toHaveBeenCalledOnce();
  });
  it('accepts a PDF from its own frame and disposes the runtime', async () => {
    const job = convertOfficeToPdf(new Uint8Array([1]), 'pptx');
    await vi.advanceTimersByTimeAsync(0);
    start();
    settle({ type: 'office-result', buffer: new TextEncoder().encode('%PDF-1.7').buffer, slideMode: 'all-slides-no-notes' });
    await expect(job).resolves.toMatchObject({ slideMode: 'all-slides-no-notes' });
    expect(frame.remove).toHaveBeenCalledOnce();
  });
});
