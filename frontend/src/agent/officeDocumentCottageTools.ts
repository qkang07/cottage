import { z } from 'zod';
import { cottageTool, type CottageTool } from './runtime/tool';
import { editWord } from '../domains/office/wordOoxml';
import { officeRelativePath, renderOfficeDocument } from '../domains/office/officeRender';

const operationSchema = z.object({
  op: z.enum(['replaceText', 'insertParagraphAfter', 'removeParagraph', 'setParagraphLayout']),
  paragraphId: z.string().min(1).describe('readWord(includeStructure=true) 返回的 part#pN'),
  expectedText: z.string().describe('该操作执行前的完整段落文本，必须与读取结果一致'),
  text: z.string().optional().describe('替换或新增文本'),
  search: z.string().min(1).optional().describe('仅替换唯一匹配片段；省略时替换整段文本'),
  keepNext: z.boolean().optional(),
  keepLines: z.boolean().optional(),
  pageBreakBefore: z.boolean().optional(),
}).strict().superRefine((op, ctx) => {
  if (['replaceText', 'insertParagraphAfter'].includes(op.op) && op.text === undefined) ctx.addIssue({ code: 'custom', path: ['text'], message: `${op.op} 必须提供 text` });
  if (op.op === 'setParagraphLayout' && op.keepNext === undefined && op.keepLines === undefined && op.pageBreakBefore === undefined) ctx.addIssue({ code: 'custom', message: '至少提供一项段落分页设置' });
  const textOp = ['replaceText', 'insertParagraphAfter'].includes(op.op);
  if (!textOp && op.text !== undefined) ctx.addIssue({ code: 'custom', path: ['text'], message: `${op.op} 不接受 text` });
  if (op.op !== 'replaceText' && op.search !== undefined) ctx.addIssue({ code: 'custom', path: ['search'], message: 'search 仅适用于 replaceText' });
  if (op.op !== 'setParagraphLayout' && [op.keepNext, op.keepLines, op.pageBreakBefore].some(value => value !== undefined)) ctx.addIssue({ code: 'custom', message: '分页属性仅适用于 setParagraphLayout，请使用单独操作' });
});

export const createOfficeDocumentCottageTools = (options: {
  onMutate?: () => void | Promise<void>;
}): CottageTool[] => [
  cottageTool(async input => {
    const result = await editWord({ ...input, path: officeRelativePath(input.path), outputPath: officeRelativePath(input.outputPath) });
    await options.onMutate?.();
    return result;
  }, {
    name: 'editWord',
    description: '在原 DOCX 包内修改正文、表格单元格、页眉页脚的简单段落，保留未改动的样式/关系/图片等部件。先 readWord(includeStructure=true) 获取 sha256 和 paragraphId。参考模板时 outputPath 必须使用新文件。支持唯一文本替换、继承格式插入普通段落、分页设置；复杂域/修订/控件/公式拒绝改写。完成后 renderOfficeDocument 并逐页 viewImage。',
    schema: z.object({ path: z.string().min(1), outputPath: z.string().min(1), expectedSha256: z.string().regex(/^[a-f0-9]{64}$/), operations: z.array(operationSchema).min(1).max(500) }).strict(),
  }),
  cottageTool(async (input, config) => {
    try { return await renderOfficeDocument(input, config?.signal); }
    finally { await options.onMutate?.(); }
  }, {
    name: 'renderOfficeDocument',
    description: '在浏览器内按需加载 LibreOffice WASM，将 DOCX/PPTX/XLSX 副本转为 PDF 和逐页 PNG；无需 Cottage Service，不上传文档、不回存源文件。需部署 WASM 静态资源及跨源隔离响应头。PPT 返回 presentationReview，关联图像页、幻灯片编号和元素 ID；检查 blockers，不能猜页码。按 nextRender 继续后续页；PPT 跨批次 sourceSha256 必须相同。逐页 viewImage、readPresentation 定位、editPresentation 修正后重渲染。outputDir 每次使用独立目录；生成成功不等于视觉验收。',
    schema: z.object({ path: z.string().min(1), outputDir: z.string().min(1), startPage: z.number().int().min(1).optional(), maxPages: z.number().int().min(1).max(100).optional(), dpi: z.number().int().min(72).max(200).optional(), expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('继续 PPT 检查时使用 nextRender 返回的源文件哈希，变化后需从第一页重来') }).strict(),
  }),
];
