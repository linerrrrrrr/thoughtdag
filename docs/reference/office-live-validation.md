# Windows 11 沙盘实测记录

2026-12-12，基于 `main` 的 `09cb0a19` 及工作区修改。**专用服务部署和三格式基本往返通过，正式发行验收仍未通过。** 测试使用已有 Docker Desktop 4.102、Engine 29.10.1 和 WSL 2 Linux amd64 引擎。未重启有待处理更新的虚拟机，未还原检查点。没有测试原生 Windows 容器。

## 部署和卸载

[部署用例](../../scripts/test-office-live.mjs)通过应用管理接口调用真实 Docker CLI。用验证包内同一份 amd64 资源构造无标签 OCI 归档，在已有引擎上加载 `10.0.0.1`，创建容器时指定 `--pull never`。没有手动替换部署状态或编辑回调内容。桌面用例在隔离的应用目录临时复用这次部署的配置，退出后删除临时配置。此项覆盖部署接口，未通过桌面按钮启动安装。

| 操作 | 单次耗时 | 观察结果 |
| --- | ---: | --- |
| 离线资源部署 | 167.500 秒 | 从无专用服务到健康，未提示升级 |
| 停止 | 31.044 秒 | 进入已停止状态 |
| 启动 | 138.476 秒 | 恢复健康 |
| 重启专用服务 | 181.751 秒 | 恢复健康，后续桌面编辑成功 |
| 卸载专用服务 | 32.436 秒 | 试验前后均为 0 个容器、0 个卷，原有测试镜像未变 |

容器访问宿主回调入口根路径收到预期的 404。实际授权下载、回调和写回由后续编辑验证。卸载前后核对了浏览器和桌面用例各三份文件，六个 SHA-256 均未改变。按[部署约定](office-server-deployment.md)，约 3.12 GB 无标签镜像保留为缓存，未执行全局清理。

## 编辑和切换

- 仅使用服务器时，三个格式各输入、保存、关闭和重开两轮，共六次写入。
- [浏览器往返](../../scripts/fixtures/office-live-roundtrip.mjs)使用实际客户端和受管文件目录。依次在本地、服务器、本地输入 `First001`、`Second02`、`Round003`。九次都在编辑期间拒绝切换。重新打开时复核文件 ID、路径、修订和已有内容。浏览器拦截非回环网络，记录到的外部请求及页面错误均为零。
- [桌面往返](../../scripts/fixtures/office-live-desktop.mjs)使用 0.5.27 解包程序和三个隔离配置。在画布菜单新建文件，打开节点编辑器，输入、显式保存、关闭，立即从设置切换模式，再打开同一文件。三轮输入依次为 `LabFirst`、`LabServer`、`LabReturn`。九次保存后，磁盘 SHA-256 均与应用确认修订一致，ZIP 校验和与累计内容均通过。六次切换未改动文件。最终各轮 `/api/office/` 请求均未记录 HTTP 错误。
- 下表为最终桌面用例的单次耗时，单位为毫秒。使用空白小文件和 1624 × 1081 窗口。较小的测试视口曾出现小地图遮挡操作目标，窄窗口可用性需要单独复核。

| 格式 | 本地保存 | 切到服务 | 服务保存 | 切回本地 | 再次保存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| DOCX | 723 | 1160 | 1327 | 810 | 714 |
| XLSX | 269 | 924 | 1363 | 825 | 285 |
| PPTX | 287 | 1013 | 1281 | 845 | 264 |

## 实测发现与复测

1. 镜像导入后，当前引擎返回平台清单摘要，原校验只识别配置摘要，导致 `image_mismatch`。[部署程序](../../runtime/office-deployment.mjs)现在只接受已锁定的两种摘要，仍核验系统和架构，保留引擎实际 ID 供归属检查。
2. 测试机缺少转换器运行库，首次转换返回 422，进程退出码为 `0xC0000135`。验证包在转换器目录附带[三项运行库](office-native-validation.md#无系统运行库的-windows-测试机)，未在系统安装运行库。
3. 文件关闭后立即切换曾返回 409，进一步观察到服务器 PDF 预览因切换中止并返回 504。[模式切换](../../runtime/onlyoffice-service.mjs)现在先锁定新请求，等待进行中的读写完成，再复查编辑会话。最多等待 12 秒，超时保留原模式。新增[本地写请求和服务预览回归用例](../../scripts/test-onlyoffice-service.mjs)，并重跑全部桌面往返。

## 工程包和验收边界

- `ThoughtDAG-Office-Verified/ThoughtDAG Setup 0.5.27.exe` 为 1,386,505,414 字节，SHA-256 为 `80a6b22217d399a9676eb4ba5870eeb928aa317cda276eae574c4ec4291d9c85`。本轮用解包程序运行，未执行安装器。不要混用同名的早期构建。
- 构建机和虚拟机的 `win-unpacked` 各含 18,047 个文件。按相对路径排序，将路径中的反斜杠改为正斜杠，每行拼接路径、竖线、小写文件 SHA-256 和 LF。两份清单的 SHA-256 同为 `1d17ead58964a5aff40eb4e3f61bc8734fcd560b7c9f2f548bbaa94a2dd81464`。
- 构建机用新版解包程序另测三格式本地保存、强制中断、重启恢复和再保存，九次启动、六次保存确认均通过。只读扫描核验了 3,958 个内核文件和服务清单下的 7 个配置及层文件。开发机提权、联网、已有开发环境，保留 19 个旧编辑器标记，故[发行检查](office-suite-windows.md)返回失败。
- 仍待实测的范围包括干净 Windows 普通账户断网安装和首次运行、整机断网下的服务运行、在线拉取、升级失败回退、服务异常恢复和 arm64 运行。复杂文档保真、中文输入法、选区及智能编辑功能对齐、许可与再分发审核见[套件验收矩阵](office-suite-validation.md)。以上为清理前的构建记录，后续编辑器清理见[办公套件验收记录](office-suite-validation.md)。

## 复验步骤

在隔离测试目录放入同一构建的 `win-unpacked`，把其中 `resources/payload/` 下的 `native-office`、`office-server` 两个子目录也备到测试目录根部。确保引擎已就绪，测试进程能使用本机 Docker CLI、Edge、Node.js 和项目依赖。在项目根目录执行以下命令。各操作共享测试目录，每次重新部署使用空的测试目录。命令中的路径仅为示例。

```powershell
$env:THOUGHTDAG_OFFICE_LAB = 'C:\OfficeLab'
$env:THOUGHTDAG_OFFICE_TEST_DIR = Join-Path $env:THOUGHTDAG_OFFICE_LAB 'win-unpacked'
node --input-type=module -e "import {buildTestPage} from './scripts/fixtures/build-office-dual-page.mjs'; await buildTestPage(process.env.THOUGHTDAG_OFFICE_LAB + '/page')"
foreach ($action in 'offline','probe','server-only','stop','start','roundtrip','restart') {
    node scripts/test-office-live.mjs $action
    if ($LASTEXITCODE) { throw $action }
}
foreach ($format in 'docx','xlsx','pptx') {
    node scripts/fixtures/office-live-desktop.mjs $format
    if ($LASTEXITCODE) { throw $format }
}
node scripts/test-office-live.mjs remove
npm run test:office-documents
npm run test:office-deployment
npm run test:office-native-desktop
```

若中途失败，保留测试目录诊断，用同一目录的 `node scripts/test-office-live.mjs remove` 卸载本次部署。不要导出整个测试目录，部署状态含密钥。本次选取的报告、六份测试文件和桌面截图保存在 `local-tests/office-live/office-live-evidence.zip`。各轮原始报告另存在 `local-tests/office-live/`。
