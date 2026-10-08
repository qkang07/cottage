/* Browser-only adapter for the documented LibreOffice Module / ZetaJS API. */
(() => {
  const workers = new Set();
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) { super(...args); workers.add(this); }
    terminate() { workers.delete(this); super.terminate(); }
  };
  let disposed = false;
  let id;
  let port;
  let workerScript;
  window.disposeOffice = () => {
    disposed = true;
    port?.close();
    for (const worker of workers) worker.terminate();
    if (workerScript) URL.revokeObjectURL(workerScript);
  };
  const send = (message, transfer = []) => {
    if (!disposed) parent.postMessage({ ...message, id }, location.origin, transfer);
  };
  const fail = error => send({ type: 'office-error', error: error?.message || String(error) });
  addEventListener('error', event => fail(event.error || event.message));
  addEventListener('unhandledrejection', event => fail(event.reason));
  addEventListener('pagehide', window.disposeOffice);
  addEventListener('message', async event => {
    if (event.source !== parent || event.origin !== location.origin || id !== undefined || event.data?.type !== 'office-convert') return;
    id = event.data.id;
    const { buffer, format } = event.data;
    if (!(buffer instanceof ArrayBuffer) || !['docx', 'pptx', 'xlsx'].includes(format)) { fail('无效转换请求'); return; }
    try {
      if (!crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') throw new Error('Office 页面未启用跨源隔离，请检查其 COOP/COEP 响应头');
      const base = new URL('./runtime/', location.href);
      const response = await fetch(new URL('manifest.json', base));
      if (!response.ok) throw new Error('缺少 WASM 资源，请在 frontend 执行 pnpm office:wasm 并部署 public/office-wasm/runtime');
      let manifest;
      try { manifest = await response.json(); }
      catch { throw new Error('WASM manifest.json 无效，请检查资源是否缺失或被 SPA 首页重写'); }
      if (manifest.schema !== 1) throw new Error('WASM 资源清单不兼容，请重新准备资源');
      // Fonts enter the virtual filesystem before LibreOffice initializes font discovery.
      if (!Array.isArray(manifest.fonts)) throw new Error('WASM 字体清单无效，请重新准备资源');
      const fonts = await Promise.all(manifest.fonts.map(async name => {
        if (!/^[a-zA-Z0-9_.-]+\.(otf|ttf)$/.test(name)) throw new Error('字体清单路径无效');
        const res = await fetch(new URL(`fonts/${name}`, base));
        if (!res.ok) throw new Error(`无法加载字体 ${name}`);
        return { name, bytes: new Uint8Array(await res.arrayBuffer()) };
      }));
      if (disposed) return;
      workerScript = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(new URL('soffice.js', base).href)});`], { type: 'text/javascript' }));
      window.Module = {
        canvas: document.getElementById('qtcanvas'),
        uno_scripts: [new URL('zeta.js', base).href, new URL('office-thread.js', location.href).href],
        locateFile: path => new URL(path, base).href,
        mainScriptUrlOrBlob: workerScript,
        onAbort: reason => fail(`运行时中止：${reason}`),
        preRun: [() => {
          const fs = window.FS;
          fs.mkdirTree('/usr/share/fonts/truetype/cottage');
          for (const font of fonts) fs.writeFile(`/usr/share/fonts/truetype/cottage/${font.name}`, font.bytes);
        }],
      };
      const script = document.createElement('script');
      script.src = new URL('soffice.js', base).href;
      script.onerror = () => fail('无法加载 soffice.js，请检查 WASM 静态资源部署');
      script.onload = async () => {
        try {
          port = await window.Module.uno_main;
          if (disposed) { port.close(); return; }
          port.onmessage = event => {
            try {
              if (event.data?.type === 'ready') {
                window.FS.writeFile(`/tmp/input.${format}`, new Uint8Array(buffer));
                port.postMessage({ type: 'convert', format });
              } else if (event.data?.type === 'converted') {
                const stat = window.FS.stat('/tmp/output.pdf');
                if (stat.size > 64 * 1024 * 1024) throw new Error('导出 PDF 超过 64 MiB');
                const output = window.FS.readFile('/tmp/output.pdf').slice().buffer;
                send({ type: 'office-result', buffer: output, slideMode: event.data.slideMode }, [output]);
              } else if (event.data?.type === 'error') fail(event.data.error);
            } catch (error) { fail(error); }
          };
        } catch (error) { fail(error); }
      };
      document.body.appendChild(script);
    } catch (error) { fail(error); }
  });
  parent.postMessage({ type: 'office-host-ready' }, location.origin);
})();
