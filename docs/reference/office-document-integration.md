# DOCX 独立服务对照组接入记录

本页保留单格式服务验证时的配置和行为记录。当前三种格式共用的文件、切换和关闭规则见[办公套件验收记录](office-suite-validation.md)。Windows 原生验证包默认使用本地内核，也能发现已配置的独立服务。受管服务的配置由[部署模块](office-server-deployment.md)维护。

## 目标与操作路径

用户打开画布上的 DOCX，进入文档页面，直接在公式位置双击、移动光标并键入数学快捷方式；公式、正文、行高和分页都由同一个完整文档引擎处理。保存后，原画布附件应仍是可在桌面文字处理软件中继续编辑的 DOCX。

本集成使用 ONLYOFFICE Docs 的 `DocsAPI.DocEditor`。导入时传递原始 DOCX 字节，编辑过程中不经由 ThoughtDAG 的 OMML 参数表、MathML 覆盖层或 LaTeX 转换。它是对整个文档编辑界面的替换。

默认部署使用按镜像摘要固定的官方文档服务，直接使用其完整编辑引擎。宿主负责文件会话、界面位置与保存回写；公式转换、表格操作和公式框的进入/退出由官方引擎处理。验收对照不含 ThoughtDAG 组件或样式的独立 DocsAPI 页面：同一操作在独立页面也不支持时，记录为上游能力限制；接入引起的坐标、焦点或保存差异仍须修复。本接入不维护上游公式转换器分支。

画布文件卡、阅读器和附件详情都使用同一编辑器。Windows x64 可在本地模式和[文档服务模式](https://github.com/linerrrrrrr/thoughtdag/blob/main/deploy/onlyoffice/README.md)之间切换。纯静态网页需另接宿主才能编辑。服务未配置或连接失败时显示错误，重试和导出均保留原文件。

## exe 分发与运行时配置

安装版将 ThoughtDAG 前端、本机宿主和 Electron 窗口一起打包。连接独立服务时，在当前 `userData` 下放置 `office-server/office-config.json`，完全退出并重启应用即可生效。旧版根目录文件仍可单独读取。主进程只把固定的连接和回调字段传给后端，渲染进程不会收到共享密钥。详见[目录与归属规则](office-server-deployment.md#storage)和[安装版配置](https://github.com/linerrrrrrr/thoughtdag/blob/main/deploy/onlyoffice/README.md#installed-desktop-app)。

界面内嵌不等于引擎离线化。官方 [DocsAPI](https://api.onlyoffice.com/docs/docs-api/usage-api/doceditor/) 加载文档服务提供的 iframe；[Nextcloud](https://github.com/ONLYOFFICE/onlyoffice-nextcloud) 和 [Seafile](https://manual.seafile.com/latest/extension/only_office/) 的标准接入同样保留独立文档服务。远端服务必须能够下载文件并回调专用入口，不能访问用户电脑自己的 `localhost`，也不能通过开放整个应用控制 API 来代替文件网关。

独立服务仍可作为开发阶段的比对环境。内置验证包已将编辑器和转换器放进安装资源，复用相同的 DOCX 版本、概览和高亮索引流程。离线安装、兼容性和再分发验收尚未完成。

## 文件与编辑状态

| 阶段 | 数据与行为 |
| --- | --- |
| 打开 | 从附件或受管文件读取当前 DOCX。后端为该存储空间、画布、节点、附件和读写模式建立会话；文档服务通过专用下载地址读取它。 |
| 编辑 | 原生编辑器管理光标、公式结构、键盘、正文排版和撤销。`onDocumentStateChange(false)` 仅表示编辑已送达文档服务，不能显示为附件保存成功。 |
| 保留草稿 | 文档服务的关闭和自动保存回调写入独立会话文件。隐藏编辑器、外点和关闭阅读器不提交附件。 |
| 显式保存 | 外层“保存文件”请求 force-save 并等待匹配的签名回调。文档内显式 Save 对应 `forcesavetype:1`，也进入附件保存流程。定时回调和关闭回调不取得提交附件的权限。 |
| 写回 | 返回不可变 DOCX 快照，经现有 `docxRevisionPatch` / `saveNodeFile` 流程校验原附件、记录版本并持久化。随后仅确认这份快照；晚到的新编辑仍保留为草稿。 |
| 冲突 | 原附件发生外部变化时停止覆盖，保留当前草稿。用户可以下载草稿副本，或明确重新打开已保存文件。旧会话和迟到回调不会覆盖新会话。 |
| 只读与冻结 | 使用单独的只读 key 和服务端权限；冻结前检查待保存内容，必要时沿用“保存并冻结”操作。 |

后端会话目录位于应用私有数据根目录下的 `office-sessions/`。回调成功响应在 DOCX 内容校验和原子写盘之后返回；共享密钥仅保留在后端及文档服务。浏览器持有特定会话凭证，不取得任意文件路径读写能力。

明确重新打开已保存文件后，旧草稿的下载入口保留在当前应用会话中。旧 DOCX 快照仍在后端持久保存，但目前没有跨刷新展示这些历史分叉的列表；关闭应用前应下载需要单独保留的旧副本。当前活动文档草稿的重开恢复不受此限制。

## 同一修订的阅读页与概览标记

此前编辑器保存完整 DOCX，而画布退出编辑后用 `editedText` 和简化表格重建页面。这条纯文字路径没有 DOCX 字体、段落样式、公式和分页信息。原生编辑事件也没有进入既有 `docx-highlight-drafts`，因此编辑中看得到荧光笔颜色，节点侧边却没有对应标记。

现在 DOCX 字节是唯一的文档内容来源，阅读页和概览索引都是带修订号的派生结果：

```mermaid
flowchart TD
  Editor["原生编辑器"] --> Draft["已回传的 DOCX 草稿修订"]
  Draft --> Preview["同引擎 PDF 阅读页"]
  Draft --> Marks["DOCX 高亮索引"]
  Preview --> Window["可见页绘制与文字层"]
  Marks --> Ruler["既有概览标尺与连线句柄"]
  Ruler --> Window
  Draft --> Save["显式保存"]
  Save --> File["正式 DOCX 附件"]
```

- 原生输入送达后防抖组装草稿，读取用途明确标为 `purpose: reading`。它不执行附件写回或确认；外点、收起和 Esc 本身没有增加提交动作。画布显示草稿状态，阅读副本尚未更新时显示同步状态或重试入口。
- `OfficeDocumentPreview` 请求指定 SHA-256 修订的 PDF，后端调用同一服务的转换 API。页面保留该引擎实际生成的文字、表格、图片、公式和分页；不再经过 `DocxCardPreview` 的纯文字重排。没有转换结果时显示错误与重试，不把纯文字当作保真结果。
- PDF 阅读复用现有 `PdfDocumentView` 的可见页窗口、画布位图预算和文字层。DOM 中保留轻量页占位，真正绘制与选字层仅存在于可见窗口；解析 DOCX、服务端转换和 PDF 的文字索引仍可能遍历整份文档。这是绘制虚拟化，不是只读取可见 DOCX 字节。
- DOCX 高亮复用 `docxHighlights` 与既有草稿覆盖层，进入 `50520658` 的相同概览数据模型。改色、擦除、撤销和保存尽量保持原有标记身份；保存不会另建一套标签或连线端点。
- 点击概览标签进入相同修订的阅读页，通过文字及前后文定位，再等待目标页文字层就绪。重复文字无法唯一确认时提示无法定位；不根据不同文档表示的百分比猜测段落。当前不承诺在跨域原生编辑 iframe 内选中段落，返回编辑会继续使用原 iframe 与撤销状态。

PDF 是只读投影，拥有独立的临时缓存身份，不进入画布附件或 DOCX 保存管线。初次预览使用 `previewOnly` 会话，和真正的原生只读窗口分开；这类可再生成的会话按访问及容量回收，无需等待不存在的 iframe 关闭回调。转换中的源文件不可回收。

自动阅读产生的完整 DOCX 快照不取得显式确认权限，只保留有限的历史阅读版本。正式版本、初始源、当前草稿、原生显式保存、明确导出/保留的快照以及正在转换的修订受到保护。PDF 缓存也有独立预算，不能挤占用户保存 DOCX 所需的空间。

用户验收路径是：打开带样式、表格和公式的 DOCX → 荧光笔勾画 → 节点侧边出现概览标记 → 外点收起 → 在原排版阅读页中点击标记 → 返回原生编辑 → 显式保存并重开。首次阅读的成本转移到服务端 DOCX→PDF 转换；首次定位长文标记需要建立 PDF 文字索引。缓存命中与重复定位复用相同修订，不能用绘制页数少来推断首次转换已经变快。

## 窗口、焦点与画布

一个文档会话持有一个稳定的 iframe。画布和阅读器之间转移时只更新宿主位置和裁剪范围，不移动 iframe DOM，不重新建立浏览上下文。宿主及原生视图声明 `native-document` 字体边界；应用控件使用现有设计 token。原生文档的字体和公式尺寸由其自身内容决定。

编辑窗口显示在当前文档区域，随画布位置、缩放、祖先裁剪和窗口尺寸更新。阅读器的统一关闭层把原生窗口计入同一交互边界。保存过程不禁用或移走原生输入焦点；保存期间继续键入的内容不能被较早的保存完成事件标成干净。

固定的原生文档根通过登记的 CSS 密度规则抵消应用界面缩放，再使用 transform 跟随画布。这样子 iframe 保持浏览器的真实像素比例，避免文档引擎二次放大界面及点击坐标。

画布中的未打开文件使用按需预览，以免同时加载大量完整编辑器。第一次打开需要脚本下载、DOCX 转换、字体和会话初始化；这些成本从自制公式编辑器转移到文档服务启动和首次打开。正在编辑或有待保存内容的会话保持可恢复；没有宿主的干净会话可以回收。

[导图正文](native-mind-map.md#在主题中编辑文档)在本机复用同一份原生文档与焦点。宿主只开放正文、停靠工具和当前菜单的绘制与点击区域。工具区随界面缩放，纸面随节点缩放。「视图」在可用区域呈现同一编辑器的完整文档，返回节点时恢复原缩放与滚动位置。正文工具不改普通文档窗口或外部服务的功能区。使用 `node scripts/test-mind-map-body-native.mjs` 和 `TOPIC_DPR=1.65` 核对两个显示倍率下的实际输入、视口、公式、保存和退出。

## 接入范围

- 支持本地源码应用和本地后端服务；文档服务可以使用部署说明中的 Docker 配置。
- 前端编辑入口、草稿、附件写回、导出当前 DOCX、冻结和退出窗口检查接入现有应用。
- 文档内使用编辑器自带的工具栏、数学输入和撤销。原来的公式覆盖层不会叠加到新编辑器上。
- 既有画布高亮标尺接入草稿和正式修订，跳转目标为同引擎生成的阅读页。原生 iframe 内精确光标跳转和离线 HTML 的页面快照仍未迁移，不能从原编辑器的测试结果推断为已支持。
- 静态浏览器演示不能仅靠 npm 依赖运行完整文档服务。远程多用户服务还需要独立的账户、鉴权、文件存储和部署设计；本实现的控制 API 限制为本机应用。
- 接入完整引擎不等于每一种桌面 Word 行为和排版都相同。特定字体、公式编号、表格、页眉页脚和复杂 OMML 必须以实际 DOCX 验证。

## 验证方式

```sh
npm run test:office-documents
npm run test:office-documents-ui
npm run test:office-preview-real
npm run test:office-documents-real
node scripts/test-office-runtime-config.mjs
```

| 验证层 | 所能证明的内容 |
| --- | --- |
| 后端 HTTP / 文件系统测试 | 原始字节、签名、专用回调监听、只读隔离、不可变快照、确认竞态、持久草稿、冲突、PDF 转换、可回收预览和有界阅读草稿。 |
| 高亮与阅读投影单元测试 | 真实 DOCX 草稿的颜色、擦除、撤销与稳定标记 ID；投影的修订缓存、取消、错误重试和重复段落定位。 |
| 真实服务转换测试 | 将含原生分数、表格和高亮的 DOCX 经生产转换桥生成可解析 PDF，检查精确修订响应、缓存复用、原始 DOCX 字节及显式保存权限保持不变；无需浏览器。它不替代视觉排版验收。 |
| PDF 阅读浏览器测试 | 真实 PDF.js 保留测试 PDF 的字体颜色、表格线与页图，按实际可见页绘制；长文跳页和修订更换不写回 DOCX。它不证明文档服务把任意 DOCX 转换得完全正确。 |
| 主应用浏览器契约测试 | 使用明确标记的 DocsAPI 替身，验证真实组件、iframe 生命周期、焦点边界、画布与阅读器切换及保存流程。它不能证明外部编辑器的公式排版。 |
| 真实服务浏览器测试 | 使用摘要固定的官方镜像，记录实际 SDK；鼠标双击公式并键入希腊字母、分母等结构，验证原生光标、撤销、方向键与正文点击退出，以及表格列宽拖动和反向拖动还原。保存后独立检查 DOCX XML 并重开。公式中间转换与独立 DocsAPI 页面进行能力对照，上游限制单独列出；不支持项不会被当作已通过功能。测试不使用 SDK API 写入公式或设置列宽。 |
| 用户原文档验收 | 用原始 DOCX 比对公式、编号、字体、行距与分页，并在桌面 Word 中确认保存后的公式仍可编辑。截图不足以替代这一步。 |

主功能验收不拦截原生资源，也不修改 SDK。表格先用普通边缘拖动改宽，再按住原生 Alt 精细反向拖动还原；普通拖动默认按 2.5 mm 吸附，因此还原检查明确记录所用修饰键。

基础公式与保存、分母与表格交互两组功能场景分别使用全新的应用浏览器上下文，所有操作仍经过完整 ThoughtDAG 界面和真实文档服务。[同页第二份文档启动失败的运行](https://github.com/linerrrrrrr/thoughtdag/actions/runs/48151903666)保留为失败；隔离场景通过不能证明多实例启动稳定。未知启动错误不会因此被加入已知错误豁免。

启动因果诊断另用独立浏览器上下文中的 DocsAPI 页面，只延迟原始 `BaseView.js` 请求的放行，不改响应字节。该诊断故意改变时序并关闭 HTTP 缓存，不计为正常网络功能通过。产品若出现同一经独立归因、且发生在原生编辑器就绪前的启动错误，报告保留首次原始错误，仅允许点击现有“重试连接”按钮恢复一次；未知错误、编辑器就绪或编辑后的错误、重试中新异常或未恢复，仍使验收失败。

`.github/workflows/office-documents.yml` 分开运行契约检查与真实服务检查。原生测试需要明确提供运行中的服务和匹配的签名密钥；服务缺失会失败，不会替换成模拟结果。CI 保留截图、回写 DOCX 和诊断记录。通过情况应以实际运行结果为准。

## 官方接口依据

- [集成架构与文档存储职责](https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works/)
- [公式编辑和数学自动更正](https://helpcenter.onlyoffice.com/docs/userguides/document-editor/insert-equation)
- [回调状态、显式 Save 类型和 userdata](https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/)
- [命令服务与 force-save](https://api.onlyoffice.com/docs/docs-api/additional-api/command-service/)
- [DOCX 转 PDF 请求](https://api.onlyoffice.com/docs/docs-api/additional-api/conversion-api/request/)
- [转换完成与文件地址](https://api.onlyoffice.com/docs/docs-api/additional-api/conversion-api/response/)
- [JWT 请求传输](https://api.onlyoffice.com/docs/docs-api/additional-api/signature/request/token-in-body/)

仓库接入代码遵循本仓库许可；独立部署的第三方服务有其自身许可和发行版本要求，详见[部署说明](https://github.com/linerrrrrrr/thoughtdag/blob/main/deploy/onlyoffice/README.md#distribution)。
