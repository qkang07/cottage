import { convertOfficeToPdf } from './libreOfficeWasm';
import { workspace } from '../../workspace/FileSystemWorkspace';
import { wordSha256 } from './wordOoxml';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { presentationRenderReview } from './presentationReview';
import type { InspectPresentationResult } from './presentationOoxml';

export const officeRelativePath = (raw: string) => {
  const path = raw.trim().replace(/\\/g, '/');
  if (!path || path.startsWith('/') || path.includes(':') || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('请使用工作区内的相对路径，不能含绝对路径、空段或 ..');
  }
  return path;
};

export const renderOfficeDocument = async (
  input: { path: string; outputDir: string; startPage?: number; maxPages?: number; dpi?: number; expectedSha256?: string },
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const path = officeRelativePath(input.path);
  const outputDir = officeRelativePath(input.outputDir);
  const ext = path.split('.').pop()?.toLowerCase();
  if (!['docx', 'pptx', 'xlsx', 'pdf'].includes(ext ?? '')) throw new Error('分页渲染支持 docx/pptx/xlsx/pdf');
  const bytes = await workspace.readFileBytes(path);
  if (!bytes.length || bytes.length > (ext === 'pdf' ? 64 : 32) * 1024 * 1024) throw new Error('文档为空或超出大小限制（Office 32 MiB，PDF 64 MiB）');
  const sourceSha256 = await wordSha256(bytes);
  if (input.expectedSha256 && input.expectedSha256 !== sourceSha256) throw new Error('源文档已变化，不能继续旧批次的页面检查；请从第一页重新渲染');
  let pdfBytes: Uint8Array;
  let presentation: InspectPresentationResult | undefined;
  let slideMode: string | undefined;
  if (ext === 'pdf') pdfBytes = bytes;
  else {
    signal?.throwIfAborted();
    const rendered = await convertOfficeToPdf(bytes, ext as 'docx' | 'pptx' | 'xlsx', signal);
    signal?.throwIfAborted();
    if (ext === 'pptx') {
      const { inspectPresentationBytes } = await import('./presentationOoxml');
      presentation = await inspectPresentationBytes(bytes, { includeElements: true });
    }
    slideMode = rendered.slideMode;
    pdfBytes = rendered.pdfBytes;
  }
  const pdfjs = await import('pdfjs-dist');
  signal?.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const doc = await pdfjs.getDocument({ data: pdfBytes.slice(), isEvalSupported: false }).promise;
  const jobDir = `${outputDir}/render-${crypto.randomUUID()}`;
  const pdfPath = `${jobDir}/document.pdf`;
  const pages: { page: number; path: string; width: number; height: number }[] = [];
  try {
    const start = input.startPage ?? 1;
    const max = input.maxPages ?? 20;
    const dpi = input.dpi ?? 144;
    if (!Number.isInteger(start) || start < 1 || start > doc.numPages || !Number.isInteger(max) || max < 1 || max > 100 || dpi < 72 || dpi > 200) throw new Error('无效页码或渲染范围（每批 1–100 页，72–200 DPI）');
    signal?.throwIfAborted();
    await workspace.writeFileBytes(pdfPath, pdfBytes);
    const end = Math.min(doc.numPages, start + max - 1);
    for (let n = start; n <= end; n++) {
      signal?.throwIfAborted();
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: dpi / 72 });
      if (viewport.width * viewport.height > 16_000_000) throw new Error(`第 ${n} 页过大，请降低 dpi 后重试；已生成文件在 ${jobDir}`);
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('浏览器不能创建页面画布');
      try {
        const task = page.render({ canvasContext: context, viewport });
        const abort = () => task.cancel();
        signal?.addEventListener('abort', abort, { once: true });
        try { await task.promise; }
        finally { signal?.removeEventListener('abort', abort); }
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('页面图片编码失败')), 'image/png'));
        const imagePath = `${jobDir}/page-${n}.png`;
        signal?.throwIfAborted();
        await workspace.writeFileBytes(imagePath, await blob.arrayBuffer());
        pages.push({ page: n, path: imagePath, width: canvas.width, height: canvas.height });
      } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
    }
    const sourceChanged = presentation
      ? await workspace.readFileBytes(path).then(wordSha256).then(hash => hash !== sourceSha256).catch(() => true)
      : false;
    const presentationReview = presentation ? presentationRenderReview(presentation, pages, doc.numPages, slideMode, sourceChanged) : undefined;
    const result = {
      sourcePath: path, sourceSha256, engine: ext === 'pdf' ? 'pdfjs' : 'libreoffice-wasm',
      outputDir: jobDir, pdfPath, pageCount: doc.numPages, pages,
      files: [{ path: pdfPath, created: true }, ...pages.map(page => ({ path: page.path, created: true })), { path: `${jobDir}/render.json`, created: true }],
      nextPage: end < doc.numPages ? end + 1 : null,
      allPagesRendered: start === 1 && end === doc.numPages,
      visualReview: presentationReview?.mappingValid === false ? 'blocked' : 'pending',
      presentationReview,
      nextRender: end < doc.numPages ? { path: presentation ? path : pdfPath, outputDir, startPage: end + 1, maxPages: max, dpi, ...(presentation ? { expectedSha256: sourceSha256 } : {}) } : null,
      note: presentation
        ? '这是 PPT 静态页面检查材料，尚未视觉验收。检查 presentationReview.blockers 并逐页 viewImage；后续使用 nextRender 继续读取原 PPTX，保持元素映射。跨批次 sourceSha256 不同须从第一页重新检查。修改后重新渲染，只交付最终 PPTX，除非用户要求 QA 材料。'
        : '生成图片不代表已验收。用 viewImage 查看每页，检查缺字、溢出、跨页表格和页眉页脚；修订后重新渲染。可用返回的 pdfPath 和 nextPage 继续渲染剩余页。没有看图能力时请明确告知需人工验收。',
    };
    signal?.throwIfAborted();
    await workspace.writeFileBytes(`${jobDir}/render.json`, new TextEncoder().encode(JSON.stringify(result, null, 2)));
    return result;
  } catch (error) {
    throw new Error(`分页渲染未完成：${error instanceof Error ? error.message : String(error)}。已写入的中间文件位于 ${jobDir}，不得据此宣称验收通过。`);
  } finally { await doc.destroy(); }
};
