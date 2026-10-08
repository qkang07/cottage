export type OfficeFormat = 'docx' | 'pptx' | 'xlsx';

let busy = false;

/** Each conversion owns an iframe and its workers; disposal also stops stuck UNO calls. */
export const convertOfficeToPdf = async (bytes: Uint8Array, format: OfficeFormat, signal?: AbortSignal) => {
  signal?.throwIfAborted();
  if (!window.isSecureContext || !window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw new Error('LibreOffice WASM 需要 HTTPS（或 localhost）及跨源隔离：部署端设置 COOP=same-origin、COEP=require-corp 后刷新页面。文档尚未完成视觉验收。');
  }
  if (busy) throw new Error('浏览器正在转换另一份 Office 文档，请在当前转换结束后重试');
  busy = true;
  try {
    const { validateOfficePackage } = await import('./officePackageValidation');
    await validateOfficePackage(bytes, format, signal);
    signal?.throwIfAborted();
    return await new Promise<{ pdfBytes: Uint8Array; slideMode?: 'all-slides-no-notes' }>((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.title = 'LibreOffice WASM';
      frame.src = new URL(`${import.meta.env.BASE_URL}office-wasm/host.html`, location.href).href;
      const id = crypto.randomUUID();
      let settled = false;
      let started = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        window.removeEventListener('message', receive);
        // Same-origin function terminates Emscripten workers synchronously, even when UNO hangs.
        try { (frame.contentWindow as (Window & { disposeOffice?: () => void }) | null)?.disposeOffice?.(); } catch { /* frame failed to load */ }
        frame.remove();
      };
      const finish = (error?: Error, result?: { pdfBytes: Uint8Array; slideMode?: 'all-slides-no-notes' }) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error); else resolve(result!);
      };
      const abort = () => finish(new DOMException('文档转换已取消', 'AbortError'));
      const timer = setTimeout(() => finish(new Error('LibreOffice WASM 加载或转换超过 180 秒，运行环境已释放。请检查静态资源、字体和浏览器内存后重试。')), 180_000);
      const receive = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
        const message = event.data;
        if (message?.type === 'office-host-ready' && !started) {
          started = true;
          const buffer = bytes.slice().buffer;
          frame.contentWindow!.postMessage({ type: 'office-convert', id, format, buffer }, location.origin, [buffer]);
        } else if (message?.id === id && message.type === 'office-error') {
          finish(new Error(`LibreOffice WASM：${String(message.error).slice(0, 1000)}。文档尚未完成视觉验收。`));
        } else if (message?.id === id && message.type === 'office-result') {
          if (!(message.buffer instanceof ArrayBuffer) || message.buffer.byteLength > 64 * 1024 * 1024) {
            finish(new Error('LibreOffice WASM 返回的 PDF 无效或超过 64 MiB')); return;
          }
          const pdfBytes = new Uint8Array(message.buffer);
          if (new TextDecoder().decode(pdfBytes.subarray(0, 5)) !== '%PDF-') {
            finish(new Error('LibreOffice WASM 未返回有效 PDF')); return;
          }
          finish(undefined, { pdfBytes, slideMode: message.slideMode === 'all-slides-no-notes' ? message.slideMode : undefined });
        }
      };
      frame.onerror = () => finish(new Error('无法加载浏览器 Office 运行环境，请检查 office-wasm 静态资源部署'));
      window.addEventListener('message', receive);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else document.body.appendChild(frame);
    });
  } finally { busy = false; }
};
