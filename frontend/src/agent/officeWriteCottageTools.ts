import { cottageTool, type CottageTool } from '@/agent/runtime/tool';
import { getActiveChatReferences } from '../chat/activeReferences';
import { batchGenerateOfficeDocs } from '../domains/office/batchGenerate';
import { renderOfficeTemplate } from '../domains/office/templateEngine';
import { isOptionalToolEnabled, type OfficeWriteToolName } from './toolCatalog';
import { editPresentation, writeOfficeDocument } from './officeDocuments';
import {
  resolveWritePresentationOptions,
  resolveWriteWordOptions,
} from './resolveWriteOfficeOptions';
import {
  toolBatchGenerateOfficeDocsInputSchema,
  toolEditPresentationInputSchema,
  toolRenderOfficeTemplateInputSchema,
  toolWritePresentationInputSchema,
  toolWriteWordInputSchema,
} from './officeWriteSchema';

export const createOfficeWriteCottageTools = (options: {
  enabledTools: readonly string[];
  onMutate?: () => void | Promise<void>;
}): CottageTool[] => {
  const enabled = options.enabledTools;
  const tools: CottageTool[] = [];
  const notify = async () => {
    await options.onMutate?.();
  };

  const add = (name: OfficeWriteToolName, t: CottageTool) => {
    if (isOptionalToolEnabled(enabled, name)) tools.push(t);
  };

  add(
    'writeWord',
    cottageTool(
      async (input) => {
        const resolved = resolveWriteWordOptions(input, getActiveChatReferences());
        const result = await writeOfficeDocument(resolved.path, resolved.content, {
          mode: resolved.mode,
          target: resolved.target,
        });
        await notify();
        return result;
      },
      {
        name: 'writeWord',
        description:
          '新建 Word（docx），支持 replace 或安全 patch（段落范围，无法映射时拒绝）。新文档用 blocks（title/heading/paragraph/bullet/numbered/table/image/columns/pageBreak），表格可指定 columnWidths 权重；默认 Letter 页面、黑色标题、表头重复和单元格留白。既有模板请 readWord(includeStructure=true) 后 editWord 到新文件，避免 replace 重建。写入后 renderOfficeDocument 并逐页 viewImage。',
        schema: toolWriteWordInputSchema,
      },
    ),
  );

  add(
    'writePresentation',
    cottageTool(
      async (input) => {
        const resolved = resolveWritePresentationOptions(
          input,
          getActiveChatReferences(),
        );
        const result = await writeOfficeDocument(resolved.path, resolved.content, {
          mode: resolved.mode,
          target: resolved.target,
        });
        await notify();
        return result;
      },
      {
        name: 'writePresentation',
        description:
          '新建或完整重建原生可编辑 PPTX。V3 以受约束 HTML/CSS 测量布局，支持构图模块、参考样式、native-template 和临时设计稿；V2 继续兼容。正式写入返回 visualReview=required 和 review.args：处理 warnings 后调用 renderOfficeDocument，再逐页 viewImage。HTML 测量和 OOXML 回读不等于视觉验收；draftOnly 尚未生成最终 PPTX。',
        schema: toolWritePresentationInputSchema,
      },
    ),
  );

  add(
    'editPresentation',
    cottageTool(
      async (input) => {
        const result = await editPresentation(input.path, input.operations);
        await notify();
        return result;
      },
      {
        name: 'editPresentation',
        description:
          '原位编辑既有 PPT：增改删常用元素、图片、等尺寸表格/图表、已有备注和页面，保留未修改的复杂对象。先 readPresentation(includeElements=true) 获取当前 elementId；渲染图片的定位信息仅作为线索。V3 源稿能安全同步时同步，否则标记 stale。每次编辑都需按返回的 review.args 重新 renderOfficeDocument 并逐页 viewImage，旧页面不能作为新版本的验收。',
        schema: toolEditPresentationInputSchema,
      },
    ),
  );

  add(
    'renderOfficeTemplate',
    cottageTool(
      async (input) => {
        const result = await renderOfficeTemplate(input);
        await notify();
        return result;
      },
      {
        name: 'renderOfficeTemplate',
        description: '基于 docx/pptx 模板进行 {{变量}} 渲染输出。PPT 输出会附带 review.args，须继续渲染与逐页看图，变量替换成功不等于视觉验收通过。',
        schema: toolRenderOfficeTemplateInputSchema,
      },
    ),
  );

  add(
    'batchGenerateOfficeDocs',
    cottageTool(
      async (input) => {
        const result = await batchGenerateOfficeDocs(input);
        await notify();
        return result;
      },
      {
        name: 'batchGenerateOfficeDocs',
        description: '对同一模板按变量列表批量生成文档。generated 中每份 PPT 都有自己的 review.args，须逐份渲染、逐页看图，不能以一份的检查替代全批验收。',
        schema: toolBatchGenerateOfficeDocsInputSchema,
      },
    ),
  );

  return tools;
};
