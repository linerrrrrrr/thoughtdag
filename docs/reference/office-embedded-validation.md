# DOCX 本地 WASM 对照组验证

本页记录早期单格式原型，保留用于迁移对照。原生组件的后续验证见[三种文档的本地原生内核验证](office-native-validation.md)，当前结论与待验项目见[办公套件验收记录](office-suite-validation.md)。

2026-12-12，Windows x64，迁移验证中。当前产物仅用于本地工程测试，未批准公开发布。普通安装包、静态站点和源码对照组仍保留旧编辑器。内置验证包只向本机宿主请求文档，资源或转换失效时报告错误，不启用另一个编辑器。

## 选型依据

| 方案 | 运行时与兼容性 | 证据及尚缺的条件 |
| --- | --- | --- |
| 浏览器编辑器与 x2t WASM | 使用项目已有 Electron 和本机子进程，同一套数据文件可随各平台打包 | 已在浏览器与 Windows x64 解包版实测。本次选作原型。复杂文档的峰值内存、速度、替代字体、源代码对应关系和其他平台仍待验证 |
| [原生 Desktop Editors](https://github.com/ONLYOFFICE/DesktopEditors) 与本机转换子进程 | 将原生库、字体与依赖按平台随包交付。每个系统及架构都需独立构建、签名并处理异常退出 | 拟作为 WASM 资源占用或保真度不合格时的下一条路线。须确认可嵌入的接口与再分发授权。尚未完成这条路线的原型 |
| 随包提供完整文档服务和运行环境 | 桌面端需托管完整服务栈及其依赖，还要分别验证端口、权限、升级、回收和系统兼容 | 保留原服务的开发对照测试。没有把容器、虚拟化、系统 Node.js 或外部服务作为安装前提 |

原型固定使用 [OnlyofficePersonal 的特定提交](https://github.com/fernfei/OnlyofficePersonal/tree/7583158067fb0c9bdb312cbdc76d4f9fa32ef6c9) 中的文字编辑器、公共资源与转换器。用[另一套字体清单及映射](https://github.com/ranuts/document/blob/c9827059979023b434be339eaace098e8dbadf56/docs/font-licenses.md)替换随附的文档字体。替代字体可能影响换行、页数、数学符号和生僻字。样本通过不能证明所有字体的授权或布局兼容。

构建脚本固定两个提交和整份资源清单的 SHA-256。打包前逐文件核对，加载时复验请求命中的文件。引擎目录含 3,902 项清单记录，另存清单本身。预编译文件可以按散列重复装配，尚缺从完整对应源码重建编辑器与转换器的证据。升级时须重新核对来源、构建脚本、许可文本、字体与每个文件的差异，审核后才更新 `runtime/embedded-office.mjs` 和 Windows 脚本中的摘要。

## 本机工作流

1. “更多操作”中新建 DOCX 或导入已有文件。原始字节、受管文件和现有版本库继续沿用。早期只有正文的副本可单独导出。缺少原始字节的材料无法还原已丢失的排版。
2. 打开时由应用宿主建立分文档的本机会话。校验 SHA-256 后通过独立通道传递二进制。编辑器位于单独的回环源，只提供静态资源。它不取得应用会话令牌、文档下载地址、用户文件路径或通用控制接口。禁止脚本外联、服务工作线程、宏和插件。SDK 仍依赖同源脚本和动态代码执行，需保留沙箱和源隔离。
3. 编辑器按约 1.2 秒间隔调度草稿快照，导出、校验和落盘本身还需要时间。收起、外点和 Esc 不提交附件。退出前尚未生成的快照遇到进程崩溃仍可能丢失。持久化草稿在应用数据目录下的 `office-sessions/` 中，按修订哈希比较后写入。响应丢失时只认领本次生成的同一份字节。存储冲突时可以下载当前编辑副本。
4. “保存文件”、真实快捷键或受支持的原生保存按钮明确触发写回。宿主签发对应修订，应用核对当前项目、附件和磁盘版本，写入文件及版本记录后确认该修订。继续输入的内容仍是草稿。只读和冻结会话不能提交。外部源变更需明确重新打开，保留分叉草稿。
5. 阅读和导出按不可变 DOCX 修订生成 PDF。阅读显示修订后的文本，保存保留插入、删除与批注。预览按需绘制，取消最后一个阅读者后停止该次本地转换。导出画布 HTML 只用正式附件。章节索引来自导入或保存的标题、继承样式与大纲级别，旧附件补缺失索引。编辑中章节标记以已保存版本为准。高亮可跟随草稿。重复句段无法消歧时停止定位。
6. 在阅读页选字提问。保留引用原文、附件、页码、几何和修订标识。不同修订不复用旧页面坐标。测试用模拟模型检查请求内容，不把用户文档传给外部模型。原生编辑器内部的直接划词、完整章节管理和跨修订引用重新定位仍须验收。

## 复测

构建机需要 Git、项目依赖及 Windows x64 Electron。只在构建阶段下载固定的上游资源，安装端无需执行以下命令。构建输出位于 `desktop/out/office-validation/`，与常规安装包隔离。只在一次性测试系统中安装，避免替换现用应用和协议关联。

```sh
npm run office:stage
npm run test:office-documents
npm run test:office-documents-ui
npm run test:office-embedded
node scripts/test-overview-ruler.mjs
npm --prefix desktop run office:win:validation
npm run test:office-embedded-desktop
```

开发环境可在本机服务中设置 `THOUGHTDAG_EMBEDDED_OFFICE=1`，浏览器前端使用 `VITE_DOCX_ENGINE=auto`。安装版通过构建元信息选择本地内核，不要求用户设置这些开关。验证包关闭更新检查及菜单星标刷新。桌面自动化使用独立数据目录、空 PATH、禁用外部域名解析和渲染进程请求拦截，不注册系统协议。

| 验证 | 覆盖范围 |
| --- | --- |
| 本机会话 | 9 组测试覆盖来源和凭证、只读、并发修订、重启、冲突分叉、旧会话迁移、损坏记录、存储限额和版本回收 |
| 浏览器实测 | 真实编辑器、WASM、PDF.js 和合成双页 DOCX。模拟组合输入，收起并重启会话，重开后依次通过宿主按钮、Ctrl+S 和原生工具栏保存。中断草稿响应并验证恢复。禁用草稿写入后验证独立下载 |
| 保存前后 | 解压检查 CRC、OMML 分式、表格及合并单元格、图片像素、中文标题样式、分页符、页眉和页脚、荧光笔、批注范围、修订和正文。另核对两页阅读结果、定位和 HTML 导出。未做整页像素一致性认证 |
| 模拟服务 | 选区提问、AI 请求内容和回链、旧正文副本、冻结、撤销、阅读窗口、重复句段与跨修订定位。模拟结果不能代替真实内核全部功能测试 |
| 解包程序 | 独立用户目录启动三次。新建、编辑、保存、退出并重开。再编辑并等待草稿落盘，销毁测试窗口，第三次启动恢复并显式保存。核对实际受管 DOCX 与会话哈希 |

浏览器与桌面证据写入本机 `local-tests/office-embedded/`。性能比较沿同一路径记录首次阅读、打开编辑器、连续输入、草稿落盘、收起返回阅读、显式保存和重开。成本主要落在首次加载、整包转换、字体和预览内存上。应在固定硬件、相同样本和字体下复测冷暖启动、长文档及多文档的延迟和峰值内存，并与已认可版本对照。当前单次计时只供排查。

## 2026-12-12 本机记录

- 本地 x64 验证安装程序为 `ThoughtDAG Setup 0.5.27.exe`，326,042,534 字节，未签名，SHA-256 为 `ef850d9a21ee565212cf4461ca8c2e10b8bf2a09775b0ea2319566b53470b6a0`。这是本次产物的标识，后续构建需要重新记录。
- 使用空缓存重新获取固定提交并装配，3,902 个引擎文件的清单摘要相同。引擎和清单合计 416,051,989 字节。安装程序内的 7z 载荷完整性测试通过，17,803 个带 CRC 的文件与解包目录逐项相符。详见 `installer-archive.json`。
- `desktop/report.json` 记录三次解包程序启动、两次正式提交、零渲染进程外网请求和零异常。没有运行安装向导，也未断开主机网卡。此测试无法证明主机进程没有发起任何网络连接。
- `timings.json` 中的真实双页案例首次阅读耗时 1,900 ms，打开编辑器 982 ms，显式保存 469 ms。采样时其他构建任务在运行，不作为性能基线。
- `npm run perf:canvas` 以 main 的 `09cb0a19` 为参考，每版预热后测 7 轮，另以相同场景复测 15 轮。15 轮普通画布平移帧间隔 P95 中位数均为 30.0 ms，通过。恢复输入由 240.1 ms 变为 241.5 ms，样本波动跨过容差，结论为 `inconclusive`。详见 `canvas-base15.json` 与 `canvas-current15.json`。这项检查不覆盖长 DOCX 的编辑延迟。
- `windows-unpacked.json` 对构建目录运行正式检查，结果为失败。清单 3,902 项 SHA-256 均匹配。扫描发现旧引擎的脚本、样式和 worker，另有文档中出现同名字符串的命中。系统正在提权运行，有三个活动网络适配器，装有 Office、WSL、虚拟机平台和系统 Node.js。

## 正式交付前的阻塞项

1. 在未安装 Docker、WSL、Office、系统 Node.js 等组件的干净 Windows 系统上，用普通用户断网执行安装前检查、实际安装、首次启动前检查和完整操作。安装程序散列应从构建记录独立取得。用系统中文输入法验证候选窗、组合中 Enter 和 Esc、公式修改、分页、批注、修订及崩溃后的恢复。复核系统进程、外联、版本记录与实际页面。补齐当前支持的其他系统及架构测试。本次宿主具备外部组件和活动网络，无法用来签收。
2. 按[官方许可和商标说明](https://www.onlyoffice.com/blog/2026/05/onlyoffice-license-and-trademark-policy)核对嵌入、组合分发、对应源码、修改记录、商标及通知义务。仓库原有 MIT 许可不自动涵盖捆绑的引擎、字体、图标或第三方库。下一步优先从匹配的 [sdkjs](https://github.com/ONLYOFFICE/sdkjs)、[web-apps](https://github.com/ONLYOFFICE/web-apps) 与 [core](https://github.com/ONLYOFFICE/core) 建立可审计构建，参考 [CryptPad 的 WASM 构建](https://github.com/cryptpad/onlyoffice-x2t-wasm)。若当前发行模式无法满足条件，须取得覆盖本机嵌入和离线再分发的授权后再交付。
3. 内置验收通过后，删除 SuperDoc、Legacy、专用依赖与适配层、旧补丁、选择器、独立服务配置与回退路径。所有发行入口使用同一内核，保留独立读取、生成、索引和历史文件迁移能力。重新生成锁文件，干净安装后核对依赖树、所有构建清单、静态资源及安装目录，复跑功能和异常恢复用例。

干净 Windows 检查脚本使用系统 PowerShell 5.1，所有路径均为测试系统上的绝对路径，报告文件必须尚不存在。

```powershell
.\scripts\verify-office-windows.ps1 -Mode preflight -Installer $setup -InstallerSha256 $hash -ReportPath $before
# Install offline as a standard user. Run the next check before first launch.
.\scripts\verify-office-windows.ps1 -Mode installed -Installer $setup -InstallerSha256 $hash -InstallDirectory $install -ReportPath $installed
# Repeat after the complete offline and recovery tests.
.\scripts\verify-office-windows.ps1 -Mode installed -Installer $setup -InstallerSha256 $hash -InstallDirectory $install -ReportPath $after
```

迁移期可附加 `-Migration` 收集旧资源清单，检查仍不会批准发布。最终验收不得使用该参数。脚本只记录自动检查结果，人工测试必须另附记录。
