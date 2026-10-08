import JSZip from 'jszip';
import type { OfficeFormat } from './libreOfficeWasm';

const readBounded = (entry: JSZip.JSZipObject, limit: number, signal?: AbortSignal) => new Promise<Uint8Array>((resolve, reject) => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // JSZip 3.10 exposes internalStream but omits it from JSZipObject's declarations.
  const stream = (entry as JSZip.JSZipObject & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
  let settled = false;
  const fail = (error: unknown) => {
    if (settled) return;
    settled = true; stream.pause(); signal?.removeEventListener('abort', abort); reject(error);
  };
  const abort = () => fail(new DOMException('文档检查已取消', 'AbortError'));
  signal?.addEventListener('abort', abort, { once: true });
  stream.on('data', chunk => {
    if (settled) return;
    size += chunk.length;
    if (size > limit) { fail(new Error('Office 解压部件超过大小限制')); return; }
    chunks.push(chunk);
  }).on('error', fail).on('end', () => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener('abort', abort);
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    resolve(result);
  });
  if (signal?.aborted) abort(); else stream.resume();
});

/** Read ZIP central-directory sizes before decompression (ZIP64/encrypted packages are unsupported). */
const checkDirectory = (bytes: Uint8Array, budget: { remaining: number }) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557)) throw new Error('无效 Office ZIP');
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  if (count > 10000 || view.getUint32(end + 12, true) === 0xffffffff || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Office ZIP 条目过多或格式不支持');
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) throw new Error('Office ZIP 目录损坏');
    const size = view.getUint32(pos + 24, true);
    const nameSize = view.getUint16(pos + 28, true);
    const method = view.getUint16(pos + 10, true);
    const next = pos + 46 + nameSize + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    if (next > end || (view.getUint16(pos + 8, true) & 1) || ![0, 8].includes(method)) throw new Error('不支持加密或特殊压缩 Office ZIP');
    budget.remaining -= size;
    if (budget.remaining < 0) throw new Error('Office 展开总大小超过 128 MiB');
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameSize));
    if (/(\.xml|\.rels)$/i.test(name) && size > 16 * 1024 * 1024) throw new Error('Office XML 部件超过 16 MiB');
    if (name.includes('\\') || name.startsWith('/') || name.split('/').includes('..')) throw new Error('Office ZIP 包含无效路径');
    pos = next;
  }
  if (pos !== end) throw new Error('不支持 ZIP64 或异常 Office ZIP 目录');
};

export const validateOfficePackage = async (bytes: Uint8Array, format: OfficeFormat, signal?: AbortSignal, budget = { remaining: 128 * 1024 * 1024 }): Promise<void> => {
  signal?.throwIfAborted();
  if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('Office 输入须在 1 字节到 32 MiB 之间');
  checkDirectory(bytes, budget);
  const zip = await JSZip.loadAsync(bytes);
  const main = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' }[format];
  if (!zip.file(main)) throw new Error('Office 扩展名与内容不匹配');
  for (const entry of Object.values(zip.files)) {
    signal?.throwIfAborted();
    if (entry.dir) continue;
    const name = entry.name.toLowerCase();
    if (format === 'pptx' && /^ppt\/embeddings\/[^/]+\.xlsx$/.test(name)) {
      await validateOfficePackage(await readBounded(entry, 32 * 1024 * 1024, signal), 'xlsx', signal, budget);
      continue;
    }
    if (name.includes('vbaproject') || name.includes('/embeddings/') || name.startsWith('xl/externallinks/')) throw new Error('渲染不支持宏、任意嵌入对象或外链工作簿');
    if (!/\.(xml|rels)$/.test(name)) continue;
    const xmlBytes = await readBounded(entry, 16 * 1024 * 1024, signal);
    const encoding = xmlBytes[0] === 0xff && xmlBytes[1] === 0xfe ? 'utf-16le' : xmlBytes[0] === 0xfe && xmlBytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    const xml = new TextDecoder(encoding, { fatal: true }).decode(xmlBytes);
    if (/<!DOCTYPE|<!ENTITY|INCLUDETEXT|INCLUDEPICTURE|DDEAUTO|DDELINK|DATABASERANGE|WEBSERVICE\(/i.test(xml)) throw new Error('文档含不支持的外部内容');
    if (name.endsWith('.rels')) {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new Error('Office 关系 XML 无效');
      for (const rel of Array.from(doc.getElementsByTagNameNS('*', 'Relationship'))) {
        if (rel.getAttribute('TargetMode')?.toLowerCase() === 'external' && !rel.getAttribute('Type')?.endsWith('/hyperlink')) throw new Error('请先将外链资源嵌入文档再渲染');
      }
    }
  }
};
