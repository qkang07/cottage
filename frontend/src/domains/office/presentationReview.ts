import type { InspectPresentationResult } from './presentationOoxml';

/** A write/OOXML round trip is never evidence of a rendered visual review. */
export const presentationReviewRequired = (path: string) => ({
  visualReview: 'required' as const,
  review: {
    status: 'needs-render' as const,
    nextTool: 'renderOfficeDocument' as const,
    args: { path, outputDir: `${path.replace(/\\/g, '/').replace(/\.[^/.]+$/, '')}-review`, startPage: 1, maxPages: 20 },
    note: '先处理结构 warnings，再渲染最终 PPTX；逐页 viewImage 后才能评价版式。修改后重新渲染，旧图和 HTML/OOXML 回读不能作为最终验收。QA 目录须在允许的写入范围内。',
  },
});

export type PresentationReviewRequired = ReturnType<typeof presentationReviewRequired>;

export const presentationRenderReview = (
  inspected: InspectPresentationResult,
  pages: { page: number; path: string }[],
  pageCount: number,
  slideMode: string | undefined,
  sourceChanged: boolean,
) => {
  const mappingValid = slideMode === 'all-slides-no-notes' && pageCount === inspected.slides.length && !sourceChanged;
  return {
    status: mappingValid ? 'needs-visual-inspection' : 'blocked',
    mappingValid,
    sourceChanged,
    slideCount: inspected.slides.length,
    slideWidth: inspected.slideWidth,
    slideHeight: inspected.slideHeight,
    coordinateUnit: 'inches',
    warnings: inspected.warnings,
    blockers: [
      ...(slideMode !== 'all-slides-no-notes' ? ['WASM 转换器未确认完整幻灯片导出模式；不能猜测 PDF 页与 PPT 页的对应关系。'] : []),
      ...(pageCount !== inspected.slides.length ? [`PDF 共 ${pageCount} 页，PPT 共 ${inspected.slides.length} 页，页码映射不可用。`] : []),
      ...(sourceChanged ? ['渲染期间源 PPT 已变化或无法读取，请重新渲染，不能用旧元素 ID 修改当前文件。'] : []),
    ],
    slides: mappingValid ? pages.map(page => {
      const slide = inspected.slides[page.page - 1]!;
      return {
        slideIndex: slide.index, imagePath: page.path,
        title: slide.texts[0] ?? '', elementCount: slide.elements.length,
        elementsTruncated: slide.elements.length > 80,
        elements: slide.elements.slice(0, 80).map(element => ({
          elementId: element.id, type: element.type, editable: element.editable,
          x: element.x, y: element.y, w: element.w, h: element.h,
          text: element.texts.join('\n').slice(0, 300),
        })),
      };
    }) : [],
    note: '按 imagePath 逐页 viewImage，检查换行、缺字、遮挡、图表标签和对齐。定位后 readPresentation(includeElements=true, slideIndex) 重新获取当前元素，再 editPresentation；修正后重新渲染。静态页图无法验证动画、视频、交互和放映时序，须在目标 PowerPoint 环境检查。',
  };
};
