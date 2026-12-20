# 三种文档的本地原生内核验证

2026-12-12 在 Windows x64 开发机上验证了画布内嵌入、编辑和写回。这里记录桌面验证包的可复现路径。常规发行、干净系统安装和再分发审核仍需单独验收。独立服务的测试范围见[服务部署](office-server-deployment.md)。

## 来源与构建

| 构建输入 | 固定标识 |
| --- | --- |
| [Desktop Editors 10.0.0 官方发布页](https://github.com/ONLYOFFICE/DesktopEditors/releases/tag/v10.0.0)的 `DesktopEditors_x64.zip` | SHA-256 `54979d04f1cdca56deb0c62e0356355a45f392cdb54f04f6b7e436b1f44c3605` |
| [对应版本的许可文本](https://github.com/ONLYOFFICE/DesktopEditors/blob/v10.0.0/LICENSE) | SHA-256 `3a9b4b6ab698d668dcedcda1c2da598f4ca9789a0d8b4aefb90e00e2cb425040` |
| [字体目录、映射和许可说明](https://github.com/ranuts/document/blob/c9827059979023b434be339eaace098e8dbadf56/docs/font-licenses.md) | Git 提交 `c9827059979023b434be339eaace098e8dbadf56` |
| [微软 Visual Studio 17.14 发行清单](https://download.visualstudio.microsoft.com/download/pr/b56fea77-2133-4e37-9404-fb00a1e401b8/9dd1e539adfb60e19ec4c2f259efdd42ce0f3e6314a607d5d6fe9b1ca0f460d2/VisualStudio.vsman)中的 `Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix` | SHA-256 `4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5` |
| 补齐本地运行库后的 3,958 项资源清单 `catalog.json` | SHA-256 `b91c32906ddbf66f3dbff165d6b13b8a4ac8ff0786a8ea9c806d451222f02a38` |

首次备料由开发机联网完成。已装好仓库及桌面端构建依赖的 Windows x64 环境可从项目根目录执行以下命令。

```sh
npm run office:stage:native
npm run test:office-native
node scripts/test-office-native-fidelity.mjs
npm run test:office-suite-ui
npm --prefix desktop run office:win:native
npm run test:office-native-desktop
```

浏览器测试使用本机 Chromium，可用 `CHROME_PATH` 指定浏览器。桌面测试默认运行 `desktop/out/native-validation/win-unpacked/ThoughtDAG.exe`。常规 Windows 构建完成后，使用 `npm run test:office-native-desktop -- --standard` 检查默认发行目录和内核标识。两种测试均可用 `THOUGHTDAG_OFFICE_TEST_DIR` 指定另一份 `win-unpacked` 目录。测试不会执行安装程序。构建脚本使用 `node_modules/.cache/thoughtdag-office/` 中经摘要验证的存档和固定版本的字体材料，校验后的运行文件位于 `.office-runtime/native/`，再次运行备料命令会复核并复用这些文件。安装资源位于 `resources/payload/native-office/`。开发依赖及构建时的 Git、Node.js 和浏览器不参与解包版文档转换。

[备料脚本](../../scripts/stage-native-office.mjs)从发行存档提取 `converter/`、`editors/`、`fonts/` 和 `dictionaries/`，补入本地字体目录、还原字体文件传输前缀并保留许可文本。桌面应用不启动独立办公窗口，不调用系统字体注册。编辑器从固定目录读取字体，工具栏中的字体标签按 SDK 提供的顺序在内存中生成。缺少原字体时映射可能改变换行、符号和页数，尤其需要复核中日韩字符、数学字体和混合字体。

画布首开、阅读页和离线画布导出共用本地 PDF 转换。转换器从 `AllFonts.js` 读取映射，还需要通过 `m_sFontDir` 找到 `editors/fonts/` 下对应的编号文件。缺少目录参数时，转换可能报告成功，但正文和公式已经缺字。仅生成 PDF 时传入这个目录，画布仍按需绘制页面，首次预览无需启动交互编辑器。

桌面打包在复制时校验所有清单文件，应用启动时核对清单及转换器等关键资源，静态服务逐次校验请求的资源。升级需复核上游发行、字体、清单差异和许可，重新生成并审查固定摘要。当前能从固定的预编译包复现资源装配，尚未从完整上游源码独立重建二进制。公开分发前仍须逐项核实对应源码提供方式、许可证及附加条款、标识、字体和各依赖的分发条件。

### 无系统运行库的 Windows 测试机

早期 3,955 项清单 `c70657cc1bf8e69de8a44677f63b68e167b49a9bb39f280840d8da024f762724` 的构建在开发机上可以运行。在未安装对应系统运行库的 Windows 测试机上，第一次转换返回 HTTP 422，单独启动 `x2t.exe` 返回 `0xC0000135`。两种情况使用同一份转换器。

检查转换器和配套 DLL 的普通及延迟 PE 导入表后，构建脚本从固定的发行包提取下列三个 x64 文件至 `native-office/converter/`，与转换器同目录。三个文件的产品版本均为 14.44.35211.0，在开发机执行 `Get-AuthenticodeSignature` 的结果均为 `Valid`。不运行安装程序，也不修改系统目录或 PATH。

| 文件 | SHA-256 |
| --- | --- |
| `msvcp140.dll` | `0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9` |
| `vcruntime140.dll` | `d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066` |
| `vcruntime140_1.dll` | `1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f` |

按[微软本地部署说明](https://learn.microsoft.com/en-us/cpp/windows/deployment-in-visual-cpp?view=msvc-170)，应用需自行维护这些随包文件的更新。公开分发前还须核实适用的开发工具许可、[可分发文件清单](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution)和[运行库再分发条件](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170)。本次工程测试未作发行许可认定。

## 宿主边界与保存

1. [本地适配器](../../runtime/native-office.mjs)单独监听随机回环端口。该端口仅提供经过清单校验的编辑资源和应用桥接文件。文档路径、宿主会话凭据、转换器与应用控制接口不由该端口提供。
2. [应用客户端](../../src/lib/office-embedded.ts)以会话凭据、操作和修订请求宿主转换，向独立 iframe 传入文档二进制和媒体。宿主生成临时目录、固定任务参数和文件名，串行调用官方 `x2t.exe` 并在任务结束后清理临时目录。转换器运行在当前用户权限下，具有超时、输入输出上限和网络禁用选项。仍需在隔离系统内复核恶意输入、资源耗尽及本地文件访问边界。
3. [桥接脚本](../../runtime/status-pages/native-office-bridge.js)在官方编辑器中接入本地打开、保存、选区、定位和幻灯片放映。草稿和正式附件按版本分开。主动保存先取最新草稿，写入受管文件后确认对应修订。输入法组合中不生成快照，编辑单元格时后台读取不提前结束输入。显式保存会先尝试完成单元格编辑。
4. 当前选区回写限非空文字及单个单元格。更换选区、修改内容、切换页或选区标识失效后拒绝旧操作。表格读取返回工作表、区域、显示值及公式，最多提取 4,096 个单元格。定位支持文档页、幻灯片和工作表的 A1 范围。精确段落、对象定位和批量结构变更仍需扩展验证。

## 已执行的回归

| 范围 | 样本与断言 |
| --- | --- |
| [原生内核和会话](../../scripts/test-office-native-ui.mjs) | Edge 158、Node.js 24，三个原生编辑器同时打开。真实键盘输入、选区、已确认替换、拒绝过期替换、原生撤销、Ctrl+S、草稿快照、正式修订确认、PDF 和重开均通过。检查字体标签有效，未发现编辑资源 HTTP 错误或外部请求。 |
| DOCX | [构造的中文样本](../../scripts/fixtures/office-embedded-fixture.mjs)保留可解析的 OMML 分式、表格及合并关系、分页、标题样式、高亮、页眉页脚、图片像素、批注锚点和修订。另验证跳转至第二页。检查对象保留与逐项执行原生对象编辑有不同的覆盖范围。 |
| XLSX | 官方空白样本输入文字和 `=SUM(2,3)`，核对工作表 XML 公式及缓存值 5，读取 A1:B1 的显示值和公式。未完成输入时后台取快照返回忙碌，主动保存能保留输入。无效工作表和越界区域被拒绝。 |
| PPTX | 官方空白样本编辑和重开，核对首张幻灯片的 XML 文字、当前页、原生放映与 Esc 退出。 |
| [结构保真样本](../../scripts/test-office-native-fidelity.mjs) | 在官方空白文档中构造对象，直接调用转换器打开与导出。XLSX 共 8 项通过，覆盖跨表公式与缓存结果、图表数据源、数据缓存、工作表顺序及合并关系。PPTX 共 10 项通过，覆盖标题、备注、母版、版式、切换、动画及目标、图片位置和像素。该项仅检查 XML 结构和图像，未对这些对象执行界面编辑或动画播放。 |
| [首次生成阅读页](../../scripts/test-office-native-fidelity.mjs) | 在打开编辑器前直接读取三种样本生成的 PDF 文本，核对 DOCX 中文页眉页脚、标题、正文和分式字符，XLSX 表头、数字和图表分类，以及 PPTX 标题和母版文字。 |
| [打包后的桌面应用](../../scripts/test-office-native-desktop.mjs) | Electron 43.3.0、应用 0.5.27。使用独立用户目录、临时数据根和空 PATH，禁止协议注册与更新，限制浏览器网络。三种文件均通过画布菜单新建、节点内键盘输入、显式保存、核对受管文件 SHA-256 与 XML、退出及重新启动。 |
| 解包版中断恢复 | 三种格式逐一测试。首次重启后继续输入，等待草稿写盘，校验内容并确认正式文件未变化，强制销毁应用窗口。再次启动原项目时识别同一草稿并显式保存。三份恢复文件的 SHA-256 均与中断前的草稿一致。整组测试共 9 次进程启动、6 次正式保存确认，未捕获编辑器错误或外部网络请求。 |

运行记录在 `local-tests/office-native/` 下的 `report.json`、`fidelity/report.json` 和 `desktop/report.json`。相邻目录保留测试截图和本次生成的文件。脚本只清理它创建的临时会话及隔离配置。

## 仍须验收

- 干净 Windows 普通用户、系统级断网、真实安装和卸载、首次使用与拒绝安装服务器运行环境。开发机的隔离用户目录、空 PATH 和浏览器拦截无法证明这些条件。
- 中文输入法实机组合输入、文档内公式与图表编辑、嵌入对象、跨工作表引用和图表数据源、幻灯片母版、动画、备注及切换效果。图片、批注与修订保留验证只覆盖指定样本。当前桥未提供宏、插件、打印、拼写检查及完整媒体和加密能力。
- 大文件、多文档资源峰值、转换器超时或崩溃、尚未写入检查点的输入，以及其他系统和处理器架构。已落盘草稿恢复无法保障最后一次输入一定存在。
- [专用沙盘](office-live-validation.md)已完成真实服务部署和三格式同文件往返。复杂样本跨模式保真、两种模式的功能差异及许可审核仍需验证。旧交互编辑器及专用依赖已移除，发布验收单独进行。
