import { workspace } from '../../workspace/FileSystemWorkspace';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML = 'http://www.w3.org/XML/1998/namespace';
const PART = /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/;
const elements = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS(W, name));
const own = (root: Element, name: string) => Array.from(root.children).find(e => e.namespaceURI === W && e.localName === name);
const attr = (node: Element | undefined, name: string) => node?.getAttributeNS(W, name) ?? undefined;
const parse = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Word XML 无法解析');
  return doc;
};
const textOf = (p: Element) => {
  let text = '';
  const visit = (node: Element) => {
    if (node !== p && node.namespaceURI === W && node.localName === 'p') return;
    if (node.namespaceURI === W && node.localName === 't') text += node.textContent ?? '';
    else if (node.namespaceURI === W && node.localName === 'tab') text += '\t';
    else if (node.namespaceURI === W && ['br', 'cr'].includes(node.localName)) text += '\n';
    else for (const child of Array.from(node.children)) visit(child);
  };
  visit(p);
  return text;
};

export const wordSha256 = async (bytes: Uint8Array) => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', bytes.slice().buffer),
)).map(n => n.toString(16).padStart(2, '0')).join('');

const load = async (path: string) => {
  if (!/\.docx$/i.test(path)) throw new Error('仅支持 .docx');
  const bytes = await workspace.readFileBytes(path);
  if (bytes.length > 32 * 1024 * 1024) throw new Error('Word 文件超过 32 MiB');
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  if (!zip.file('word/document.xml')) throw new Error('无效 DOCX：缺少 word/document.xml');
  return { zip, sha256: await wordSha256(bytes) };
};

const ancestor = (node: Element, name: string) => {
  let parent = node.parentElement;
  while (parent) { if (parent.namespaceURI === W && parent.localName === name) return parent; parent = parent.parentElement; }
  return undefined;
};

export const inspectWord = async (path: string, options: { part?: string; start?: number; limit?: number } = {}) => {
  const { zip, sha256 } = await load(path);
  const part = options.part ?? 'word/document.xml';
  if (!PART.test(part)) throw new Error('structurePart 必须是正文、页眉、页脚、脚注或尾注 XML 部件');
  const xml = await zip.file(part)?.async('string');
  if (!xml) throw new Error(`Word 部件不存在：${part}`);
  const doc = parse(xml);
  const paragraphs = elements(doc, 'p');
  const tables = elements(doc, 'tbl');
  const start = options.start ?? 1;
  const limit = options.limit ?? 200;
  if (!Number.isInteger(start) || start < 1 || !Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('结构分页需要正整数 start 和 1–500 的 limit');
  if (paragraphs.length && start > paragraphs.length) throw new Error(`structureStart 超出段落总数 ${paragraphs.length}`);
  const serializer = new XMLSerializer();
  const records = paragraphs.slice(start - 1, start - 1 + limit).map((p, offset) => {
    const pPr = own(p, 'pPr');
    const cell = ancestor(p, 'tc');
    const row = cell && ancestor(cell, 'tr');
    const table = row && ancestor(row, 'tbl');
    return {
      id: `${part}#p${start + offset}`, text: textOf(p),
      style: attr(pPr && own(pPr, 'pStyle'), 'val'),
      paragraphProperties: pPr ? serializer.serializeToString(pPr) : undefined,
      runs: elements(p, 'r').map(r => ({ text: elements(r, 't').map(t => t.textContent ?? '').join(''), properties: own(r, 'rPr') ? serializer.serializeToString(own(r, 'rPr')!) : undefined })),
      table: table ? { index: tables.indexOf(table) + 1, row: elements(table, 'tr').indexOf(row!) + 1, cell: elements(row!, 'tc').indexOf(cell!) + 1 } : undefined,
      editable: !hasComplexContent(p),
    };
  });
  return {
    sha256, part, totalParagraphs: paragraphs.length, paragraphs: records,
    nextStart: start - 1 + records.length < paragraphs.length ? start + records.length : null,
    parts: Object.keys(zip.files).filter(name => PART.test(name)),
    packageParts: Object.keys(zip.files).filter(name => !zip.files[name]!.dir),
    sections: elements(doc, 'sectPr').map(s => serializer.serializeToString(s)),
    fields: [...elements(doc, 'instrText').map(node => node.textContent ?? ''), ...elements(doc, 'fldSimple').map(node => attr(node, 'instr') ?? '')],
    tables: tables.map((table, i) => ({ index: i + 1, rows: elements(table, 'tr').length, properties: own(table, 'tblPr') ? serializer.serializeToString(own(table, 'tblPr')!) : undefined, grid: own(table, 'tblGrid') ? serializer.serializeToString(own(table, 'tblGrid')!) : undefined })),
    stylesXml: start === 1 ? await zip.file('word/styles.xml')?.async('string') : undefined,
    numberingXml: start === 1 ? await zip.file('word/numbering.xml')?.async('string') : undefined,
    warnings: ['结构读取不能验证分页或视觉排版；请渲染并逐页查看。段落 ID 与 sha256 绑定，修改后须重新读取。'],
  };
};

const hasComplexContent = (p: Element) => {
  const blocked = ['fldChar', 'fldSimple', 'instrText', 'drawing', 'object', 'pict', 'ins', 'del', 'sdt', 'footnoteReference', 'endnoteReference', 'tab', 'br', 'cr'];
  return blocked.some(name => elements(p, name).length > 0)
    || elements(p, 'p').length > 0
    || p.getElementsByTagNameNS('http://schemas.openxmlformats.org/officeDocument/2006/math', '*').length > 0
    || Boolean(ancestor(p, 'ins') || ancestor(p, 'del') || ancestor(p, 'sdt') || ancestor(p, 'fldSimple'))
    || isWithinField(p);
};

// A complex field can start in a previous paragraph (for example a TOC).
const isWithinField = (p: Element) => {
  let depth = 0;
  for (const field of elements(p.ownerDocument, 'fldChar')) {
    if (!(field.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const type = attr(field, 'fldCharType');
    if (type === 'begin') depth++;
    else if (type === 'end') depth = Math.max(0, depth - 1);
  }
  return depth > 0;
};

export type WordEditOperation = {
  op: 'replaceText' | 'insertParagraphAfter' | 'removeParagraph' | 'setParagraphLayout';
  paragraphId: string;
  expectedText: string;
  text?: string;
  search?: string;
  keepNext?: boolean;
  keepLines?: boolean;
  pageBreakBefore?: boolean;
};

const setText = (node: Element, text: string) => { node.textContent = text; node.setAttributeNS(XML, 'xml:space', 'preserve'); };
const replaceText = (p: Element, search: string, replacement: string) => {
  if (hasComplexContent(p)) throw new Error('目标段落包含域、修订、控件、图片、换行或公式，不能安全进行文本替换；请保留此段落。');
  if (/[\r\n\t]/.test(replacement)) throw new Error('文本替换不支持换行或制表符，请插入独立段落');
  const text = textOf(p);
  if (!text && !search) {
    const run = p.ownerDocument.createElementNS(W, 'w:r');
    const props = elements(p, 'rPr')[0]; if (props) run.appendChild(props.cloneNode(true));
    const node = p.ownerDocument.createElementNS(W, 'w:t'); setText(node, replacement); run.appendChild(node); p.appendChild(run);
    return;
  }
  const start = text.indexOf(search);
  if (!search || start < 0 || text.indexOf(search, start + 1) >= 0) throw new Error('search 必须在目标段落中唯一匹配');
  const end = start + search.length;
  let offset = 0;
  for (const node of elements(p, 't')) {
    const value = node.textContent ?? '';
    const from = offset; offset += value.length;
    if (offset <= start || from >= end) continue;
    setText(node, value.slice(0, Math.max(0, start - from)) + (from <= start ? replacement : '') + value.slice(Math.max(0, end - from)));
  }
};

/** Rewrite only selected XML parts; every other package entry is retained. */
export const editWord = async (input: { path: string; outputPath: string; expectedSha256: string; operations: WordEditOperation[] }) => {
  if (!/\.docx$/i.test(input.outputPath)) throw new Error('outputPath 必须以 .docx 结尾');
  if (!input.operations.length) throw new Error('operations 不能为空');
  const { zip, sha256 } = await load(input.path);
  if (Object.keys(zip.files).some(name => name.startsWith('_xmlsignatures/'))) throw new Error('带数字签名的 DOCX 不支持编辑；请先在 Word 中处理签名并另存副本');
  if (sha256 !== input.expectedSha256) throw new Error('Word 文档已变化，请重新 readWord(includeStructure=true) 后再编辑');
  const docs = new Map<string, { doc: Document; paragraphs: Element[] }>();
  for (const operation of input.operations) {
    const match = /^(word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml)#p([1-9]\d*)$/.exec(operation.paragraphId);
    if (!match) throw new Error(`无效 paragraphId：${operation.paragraphId}`);
    const part = match[1]!;
    let loaded = docs.get(part);
    if (!loaded) {
      const xml = await zip.file(part)?.async('string');
      if (!xml) throw new Error(`部件不存在：${part}`);
      const doc = parse(xml);
      loaded = { doc, paragraphs: elements(doc, 'p') }; docs.set(part, loaded);
    }
    const p = loaded.paragraphs[Number(match[2]) - 1];
    if (!p || !loaded.doc.documentElement.contains(p) || textOf(p) !== operation.expectedText) throw new Error(`段落内容不匹配：${operation.paragraphId}，请重新读取`);
    const doc = loaded.doc;
    if (operation.op === 'replaceText') {
      if (operation.text === undefined) throw new Error('replaceText 需要 text');
      replaceText(p, operation.search ?? operation.expectedText, operation.text);
    } else if (operation.op === 'insertParagraphAfter') {
      if (operation.text === undefined || /[\r\n\t]/.test(operation.text)) throw new Error('insertParagraphAfter 需要不含换行/制表符的 text');
      if (hasComplexContent(p) || elements(p, 'sectPr').length || ancestor(p, 'tc') || part !== 'word/document.xml' || p.parentElement?.localName !== 'body') throw new Error('只允许在普通正文段落后插入；表格、分节或复杂段落须保留');
      const next = doc.createElementNS(W, 'w:p');
      const props = own(p, 'pPr'); if (props) next.appendChild(props.cloneNode(true));
      const run = doc.createElementNS(W, 'w:r');
      const runProps = elements(p, 'rPr')[0]; if (runProps) run.appendChild(runProps.cloneNode(true));
      const text = doc.createElementNS(W, 'w:t'); setText(text, operation.text); run.appendChild(text); next.appendChild(run);
      p.parentNode!.insertBefore(next, p.nextSibling);
    } else if (operation.op === 'removeParagraph') {
      const anchored = ['sectPr', 'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'commentReference'].some(name => elements(p, name).length);
      if (hasComplexContent(p) || anchored || ancestor(p, 'tc') || part !== 'word/document.xml' || p.parentElement?.localName !== 'body') throw new Error('只允许删除不含分节、书签、批注或复杂内容的普通正文段落');
      p.remove();
    } else if (operation.op === 'setParagraphLayout') {
      let props = own(p, 'pPr');
      if (!props) { props = doc.createElementNS(W, 'w:pPr'); p.insertBefore(props, p.firstChild); }
      for (const key of ['keepNext', 'keepLines', 'pageBreakBefore'] as const) {
        if (operation[key] === undefined) continue;
        let property = own(props, key);
        if (!property) {
          property = doc.createElementNS(W, `w:${key}`);
          const order = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore'];
          const next = Array.from(props.children).find(child => {
            const rank = order.indexOf(child.localName);
            return rank < 0 || rank > order.indexOf(key);
          });
          props.insertBefore(property, next ?? null);
        }
        property.setAttributeNS(W, 'w:val', operation[key] ? '1' : '0');
      }
    } else throw new Error('未知 Word 操作');
  }
  for (const [part, { doc }] of docs) zip.file(part, new XMLSerializer().serializeToString(doc));
  const preservedHashes = new Map<string, string>();
  for (const [name, file] of Object.entries(zip.files)) {
    if (!file.dir && !docs.has(name)) preservedHashes.set(name, await wordSha256(await file.async('uint8array')));
  }
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const { default: JSZip } = await import('jszip');
  const verified = await JSZip.loadAsync(bytes);
  for (const [name, hash] of preservedHashes) {
    const file = verified.file(name);
    if (!file || await wordSha256(await file.async('uint8array')) !== hash) throw new Error(`未修改部件保真检查失败：${name}，未写入文档`);
  }
  if (await wordSha256(await workspace.readFileBytes(input.path)) !== sha256) throw new Error('编辑期间源文档已变化，未写入，请重新读取');
  const created = await workspace.getEntryKind(input.outputPath) === null;
  await workspace.writeFileBytes(input.outputPath, bytes);
  return { outputPath: input.outputPath, created, written: true, sourceSha256: sha256, sha256: await wordSha256(bytes), changedParts: [...docs.keys()], preservedPartsVerified: preservedHashes.size, visualReview: 'required', warnings: ['替换文字继承匹配起点的字形样式；未修改部件已按 SHA-256 校验。域缓存未刷新，请在 Word 中更新目录/引用。请渲染检查所有页面。'] };
};

/** Keep the legacy mammoth paragraph numbering only when it maps unambiguously. */
export const patchWordParagraphs = async (path: string, allParagraphs: string[], start: number, replacements: string[]) => {
  const { zip, sha256 } = await load(path);
  const doc = parse(await zip.file('word/document.xml')!.async('string'));
  const paragraphs = elements(doc, 'p');
  const nonempty = paragraphs.map((p, index) => ({ p, index, text: textOf(p) })).filter(p => p.text.trim());
  if (nonempty.length !== allParagraphs.length || nonempty.some((p, i) => p.text.trim() !== allParagraphs[i]?.trim())) {
    throw new Error('旧段落编号无法安全映射到 DOCX；请 readWord(includeStructure=true) 后用 editWord，避免丢失格式');
  }
  if (start < 1 || start - 1 + replacements.length > nonempty.length) throw new Error('段落范围超出文档');
  return editWord({ path, outputPath: path, expectedSha256: sha256, operations: replacements.map((text, i) => {
    const p = nonempty[start - 1 + i]!;
    return { op: 'replaceText', paragraphId: `word/document.xml#p${p.index + 1}`, expectedText: p.text, text };
  }) });
};
