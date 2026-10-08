# LibreOffice 文档处理

## 数据与状态流

办公能力包注册 `readWord`、`writeWord`、`editWord`、`renderOfficeDocument` 及已有模板工具。配置中只有旧工具名时按同一能力包解释，保留原配置文件，不要求迁移。

1. `readWord(includeStructure=true)` 保留原有纯文本读取，同时提供源文件 SHA-256、部件清单、段落 ID、表格位置、分节、样式、编号和域。结构每批默认 200 段，通过 `nextStart` 继续；页眉页脚等通过 `structurePart` 单独读取。
2. `editWord` 对指定部件的 XML 做局部修改，其他 ZIP 部件保留。开始前、写入前校验源文件哈希；每项操作校验 `expectedText`。模板任务写到不同的 `outputPath`。旧 `writeWord(mode=patch)` 只有在 mammoth 段落与 OOXML 能一一对应时才修改，不再重建整篇。
3. `renderOfficeDocument` 读取当前工作区字节，由浏览器 `convertOfficeToPdf` 按需创建同源 iframe，使用 LibreOffice WASM/UNO Worker 转换副本；无需 Cottage Service。
4. 浏览器转换入口检查跨源隔离和 ZIP 大小，限制 XML 和总展开大小，拒绝宏、任意 OLE、外链资源；PPT 图表内嵌 XLSX 递归验证。固定 PDF 过滤器，单标签页最多同时转换一个文件，180 秒加载/转换超时；取消、失败和成功均释放 iframe 与 Worker。
5. WASM 通过浏览器消息通道返回 PDF 字节。浏览器用 pdfjs 顺序生成 PNG，保存到 `outputDir/render-<UUID>/`，附带源哈希、页数和 `render.json`。每批默认 20 页；后续可用返回的 PDF 路径和 `nextPage` 继续。
6. Agent 用 `viewImage` 逐页检查；`visualReview=pending/required` 不自动变成已通过。修改后生成新的渲染目录。最终只交付用户要求的文档，中间文件保留供检查。

## 配置

浏览器部署详见 `doc-site/architecture/office-wasm.md`。运行 `pnpm fonts:pdf` 和 `pnpm office:wasm` 准备同源静态资源。下载按 SHA-256 锁定，不进入主 JS bundle；当前基础运行时约 250 MiB，另有中文字体。开发与 preview 已配置 COOP/COEP，生产服务器必须配置对应响应头。缺失资源或隔离条件时明确报错，不切换转换后端。

这次未发布的 Service Office 接口、路径设置和能力标记已移除，不迁移或重写用户工作区配置。现有工具名、输出目录及 QA 清单结构保持兼容，新增渲染的 engine 为 `libreoffice-wasm`，旧 QA 文件不会被自动标记通过。

文档在浏览器内转换；远程视觉模型看图时，图片仍会发送到所选模型。普通 Word HTML 预览不能替代分页验收。

## 与 documents skill 的对齐范围

已对齐模板优先、内容槽位映射、源哈希、保留未编辑部件、渲染后逐页检查、修订后重渲染、单独存放 QA 材料、只交付最终文件。新文档支持原生 Title、黑色标题、Letter/A4、横向、分页、表头重复、列宽和单元格留白。

当前没有完整对齐批注/修订创作、任意表格结构变更、复杂内容控件编辑、公式创作、原生 Word 域更新、Google Docs 导入和自动像素差异报告。复杂对象保持原状，相关编辑明确拒绝。LibreOffice 与 Microsoft Word 的字体和分页仍可能不同，正式提交前应在目标阅读环境复核。模板任务中绝不用 LibreOffice 另存 DOCX 作为域刷新手段。

## 失败和范围控制

- 新工具均走现有工具输入校验、风险策略和统一执行器，手工/脚本入口一致；`editWord` 的写入范围为 `outputPath`，渲染为 `outputDir`，源模板属于读取。
- 写文件经现有工作区 API，因此保留变更记录和 Plan mutation journal。输出目录每次唯一，失败后不会误用旧页面。
- 资源缺失、跨源隔离不可用、转换超时、输入不支持、页码越界、图片写入失败均返回错误。部分页面已落盘时说明目录，不宣称验收完成。
- 未启用视觉模型时需人工看图。生成成功、文字抽取和 XML 回读均不能替代视觉检查。
- 这些改动不依赖隐藏 Python、任务或编排功能。

## 手工验证

### PPT 流程补充

- V2/V3 正式写入、原位编辑、旧 patch、PPT 模板和批量输出均返回 `visualReview=required` 与 `review.args`。这是下一次工具调用指引，不会在写入工具内部偷偷创建 QA 文件或启动 WASM 转换；因此原有 Plan 写入范围保持不变，渲染时仍单独检查 `outputDir`。
- V3 `draftOnly` 返回 `visualReview=not-applicable`，不对尚未生成的 PPTX 请求最终验收。旧 patch 统一经过 `editPresentation` 同步 V3 源稿，避免修改 PPTX 后仍保留可覆盖它的旧源稿。
- UNO Worker 为 PPT 固定 `ExportHiddenSlides=true`、`ExportNotesPages=false`、`ExportOnlyNotesPages=false`，并声明 `slideMode`。渲染端按同一次读取的 PPTX 字节分析元素和生成 PDF；只有模式、页数与源版本均有效时提供页面映射。转换器未确认模式时明确 blocked。
- `presentationReview` 包含当前批次的图片、slideIndex、elementId、英寸坐标和结构 warnings；每页最多返回 80 个元素，截断时明确标记。修正前仍需读取当前 PPT，不能把截图像素直接作为元素英寸坐标。
- `nextRender` 保留原 PPT 路径并携带 `expectedSha256`。每批重新渲染当前 PPT 以保持映射，源版本变化时拒绝续批，必须从第一页重新开始。PDF 输入仍可通用分页，但没有原 PPT 的元素对应关系。
- 程序不会因为渲染成功而标记视觉通过；Agent 需要逐页 `viewImage`，修正后重渲染。该流程不能验证放映动画、视频和交互。

### 命令与场景

本轮未运行测试、类型检查或构建。可由维护者执行：

```powershell
cd C:\workspace\open-cottage\frontend
pnpm exec vitest run src/agent/toolCatalog.test.ts src/plan/scopeGate.test.ts src/domains/office/officeRender.test.ts src/domains/office/libreOfficeWasm.test.ts src/domains/office/officePackageValidation.test.ts src/domains/office/presentationReview.test.ts src/chat/messageChangedFiles.test.ts
pnpm exec vue-tsc -b
```

端到端检查：

1. 不启动 Cottage Service，验证 WASM 首次加载/缓存、资源缺失、跨源隔离响应头缺失、中文字体与子路径部署。
2. 用含多页表格、不同页眉页脚、中文字体、目录域的 DOCX：读取完整结构，局部替换并另存；比较所有未改动包部件、原文件哈希和分页图片。新段落、空段落填充、跨 run 替换、分页修改和正文段落删除分别核验。
3. 读取后在外部改源文件，再调用 `editWord`；应拒绝写入。对域、修订、复杂控件、图片段落的替换应拒绝，源文件保留。
4. 超过 20 页的文件用 `nextPage` 继续；修改后生成新目录，检查全部页面而非只看第一页。PDF 后续页渲染无需 LibreOffice。
5. Plan 只批准输出目录时允许读取其他目录的模板，但输出越界必须阻断；检查修改文件列表包含新 DOCX、PDF 和 PNG。
6. 检查 PPTX/XLSX 渲染、缺字、字体替换、超时、取消、活动文件冲突、部分页面写入失败及多会话同时请求。
7. PPT：V2、V3 正式文件、draftOnly、原位编辑、旧 patch、模板和批量入口逐一确认验收指引；含隐藏页、备注和原生图表的文件确认 PDF 页数与 PPT 页数一致，图表数据可渲染。转换器缺少 slideMode、页数不符、渲染时源文件变化、跨批次源哈希变化都不得产生可靠映射声明。

## 参考

- documents skill：`C:/Users/yuanq/.codex/plugins/cache/openai-primary-runtime/documents/26.909.12148/skills/documents/SKILL.md`、`template-distill.md`、`template-create.md`。本项目按自身运行架构实现，不依赖 Codex 私有的 Python/Node 路径。
- [ZetaJS 浏览器运行与 UNO API](https://github.com/allotropia/zetajs/blob/main/docs/start.md)
- [LibreOffice PDF 导出参数](https://help.libreoffice.org/latest/en-GB/text/shared/guide/pdf_params.html)
