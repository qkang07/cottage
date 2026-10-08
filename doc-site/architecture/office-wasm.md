# 浏览器 Office 部署

DOCX、PPTX 和 XLSX 共用 LibreOffice WASM 转 PDF，PDF.js 再生成逐页 PNG。转换在浏览器内运行，不依赖 Cottage Service；文档编辑和普通预览不触发运行时下载。远程视觉模型看图时，页面图片仍按模型配置发送给模型。

## 准备资源

在 `frontend` 目录执行：

```sh
pnpm fonts:pdf
pnpm office:wasm
```

第二条命令按 `scripts/office-wasm-assets.json` 的 SHA-256 下载和校验资源，保存到 `public/office-wasm/runtime/`。资源不进 Git，随站点静态目录部署；构建不会自动下载。当前基础资源约 250 MiB，加上现有 Noto Sans SC 字体约 258 MiB。首次使用需要下载、编译并分配 WASM 内存，后续可使用浏览器 HTTP 缓存。转换结束、取消或超时后释放运行环境。

上游 CDN 使用可变目录，内容变化时校验会明确失败。可用 `pnpm office:wasm --base-url=https://your-host.example/pinned-runtime/` 指向保存的同版本资源；路径须以 `/` 结尾。维护者升级运行时需显式执行 `pnpm office:wasm --refresh-lock`，审查资源锁定清单并重新验证 DOCX/PPTX/XLSX 转换。不会自动换版本。

运行时依赖 ZetaJS 1.2.0。发布时保留 `runtime/ZetaJS-LICENSE.txt` 和 `office-wasm/THIRD_PARTY.md`；LibreOffice/ZetaOffice 的许可及对应源码链接见该文件。WASM 资源应由同源静态站点提供，不使用将文档提交给远程转换服务的接口。

## HTTPS 与响应头

站点需使用 HTTPS（开发时可用 localhost）。应用页面及 Office 运行环境启用：

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Vite 开发和 preview 已配置这些响应头。生产部署须由静态托管或反向代理配置，HTML meta 标签不能代替它们。浏览器控制台的 `crossOriginIsolated` 应为 `true`，且 `SharedArrayBuffer` 可用。

Nginx 示例（合并到现有站点配置）：

```nginx
add_header Cross-Origin-Opener-Policy same-origin always;
add_header Cross-Origin-Embedder-Policy require-corp always;
```

保留服务器的 MIME 类型配置，`.wasm` 应使用 `application/wasm`，JavaScript 使用 JavaScript MIME 类型。不要将缺失的 `/office-wasm/` 资源重写成 SPA 首页；应返回 404。子路径部署时，目录应放在 Vite `base` 对应路径下。

跨源隔离作用于整个页面：外部图片、字体、iframe 等仍需提供适当 CORS/CORP 许可；依赖跨源 `window.opener` 的窗口流程需要单独验证。现有远程资源若被阻断，应修正其资源托管或请求方式，不应悄悄关闭隔离或切换为服务端转换。

## 字体与限制

准备脚本复用 `public/fonts/NotoSansSC-Regular.otf`，在 LibreOffice 初始化前写入虚拟字体目录。浏览器不能自动读取桌面 Word 安装的字体。额外的合法授权字体可放到 `runtime/fonts/`，并在 `runtime/manifest.json` 的 `fonts` 列表中添加文件名。字体不一致仍会导致换行和分页差异。

Office 输入限制 32 MiB，ZIP 声明展开总量限制 128 MiB，单 XML 16 MiB，PDF 输出 64 MiB；拒绝宏、任意 OLE 和外链资源，PPT 图表内嵌 XLSX 单独检查。每个标签页一次转换一个文档，加载与转换合计超过 180 秒会释放 iframe 与 Worker 并报错。PDF 输入直接使用 PDF.js，不要求 WASM。

PPT 固定包含隐藏幻灯片、不导出备注页；导出模式、页数和源哈希都有效才提供元素映射。静态图片不能验证动画、视频或交互。生成图片不等于视觉验收，Agent 或用户仍需逐页查看。

## 验证清单

尚需维护者在实际浏览器中验证：

- 不启动 Cottage Service，分别渲染中文 DOCX、含隐藏页/备注/图表的 PPTX、XLSX；确认网络只请求静态资源。
- 首次加载与缓存加载、部署子路径、中文字体、缺失资源、缺少隔离响应头。
- 取消、超时、并发请求；确认 Worker 释放，之后能启动新转换。
- PPT 超过 20 页续批、源文件变化、页数不匹配；不可靠映射应被阻断。
- 外部图片、字体、预览 iframe 和跨窗口流程在 COOP/COEP 下的兼容性。

参考：[ZetaJS 文档](https://github.com/allotropia/zetajs/blob/main/docs/start.md)、[官方 PDF 转换示例](https://github.com/allotropia/zetajs/tree/main/examples/convertpdf)。
