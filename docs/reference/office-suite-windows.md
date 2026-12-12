# Windows x64 离线验证

[检查脚本](../../scripts/verify-office-windows.ps1)支持[三格式原生验证包](office-native-validation.md)与[原有单格式对照包](office-embedded-validation.md)。脚本只读取本机环境、安装程序和指定目录。它不会运行安装程序、应用、转换器或容器，也不会更改网卡、权限或系统配置。指定 `-ReportPath` 时只新建一个 JSON 文件，已有文件不会覆盖。

## 选择构建

| 构建记录 | 检查参数 | 核对范围 |
| --- | --- | --- |
| 原生包，随包提供离线扩展 | `-Native -RequireServerBundle` | x64 平台、原生桌面配置、原生引擎、离线扩展 |
| 原生包，扩展可选 | `-Native` | 同上，允许整个扩展目录缺席，存在时仍须完整核验 |
| 单格式 WASM 对照包 | 不加上述参数 | 原有引擎、桥接与清单检查 |

每轮构建都要独立记录安装程序 SHA-256。两个构建可能使用相同的版本号和文件名。不要从待检查的安装程序临时计算预期值。预检阶段核对安装程序摘要与环境，安装目录中的构建类型和文件完整性在 `installed` 阶段核对。

## 干净系统检查步骤

在一次性 Windows x64 测试系统上，用普通用户打开系统 Windows PowerShell 5.1。测试系统应无既有应用安装、系统 Node.js、容器引擎、WSL、虚拟机平台和其他办公软件。开始前断网，直到完成全部检查。报告目录应已存在，所有路径均须为本地绝对路径，避免使用网络盘、符号链接或目录联接。

1. 从构建记录取 64 位十六进制 SHA-256。以下示例针对带扩展的原生包，文件路径按测试机调整。

```powershell
$check = 'D:\test\scripts\verify-office-windows.ps1'
$options = @{
    Native = $true
    RequireServerBundle = $true
    Installer = 'D:\test\ThoughtDAG Setup 0.5.27.exe'
    InstallerSha256 = Read-Host 'SHA-256 from the build record'
}
& $check @options -Mode preflight -ReportPath 'D:\test\before.json'
$LASTEXITCODE
```

2. 预检出现失败时停止安装并检查报告。通过后，由测试人员在断网状态下手动安装，取消安装结束时自动运行。首次启动前，指定实际安装目录，目录内应有 `ThoughtDAG.exe` 与 `resources\payload`。

```powershell
$install = Read-Host 'Absolute path of the installed application directory'
& $check @options -Mode installed -InstallDirectory $install -ReportPath 'D:\test\installed.json'
$LASTEXITCODE
```

3. 通过后手动启动应用。保持断网，不启用可选服务。按报告中 `manualChecks.required` 逐项记录。三种格式均测试新建、导入、多文件同时编辑、选区提问入口、共享文件、取消关闭、放弃修改、模拟写入失败、重试保存、导出、退出重开及异常恢复。使用副本和专用测试数据。复核中文输入法、公式和缓存结果、图表、幻灯片备注、分页和字体。另行记录网络、进程和卸载行为。

4. 完全退出应用后，在卸载前再次检查。同一轮检查沿用同一安装程序和构建记录。

```powershell
& $check @options -Mode installed -InstallDirectory $install -ReportPath 'D:\test\after.json'
$LASTEXITCODE
```

## 判读报告

- 退出码 `1` 表示失败或检查不完整。逐项查看 `failures`。安装程序散列匹配不能消除环境问题。
- 退出码 `0` 表示本次自动检查通过。`manualChecks.status` 始终为 `not_verified`，`releaseAccepted` 始终为 `false`。脚本只在开始和结束时枚举网卡，无法证明运行全程无外联。
- 仅迁移测试可在各次调用中加 `-Migration`。这会保留旧编辑器命中记录，允许继续收集迁移证据。无其他失败时返回 `2`，其他失败仍返回 `1`。正式验收不得加此参数。
- 当前原生构建应显示 `installed.documentRuntime = native-evaluation`，`verifiedEngineFiles` 与 `expectedEngineFiles` 均为 3,958。内核文件按固定摘要的清单逐一校验。主程序、转换器和[三个本地运行库](office-native-validation.md#无系统运行库的-windows-测试机)另核对 x64 文件头。若包含[离线扩展](office-server-deployment.md)，`installed.serverBundle` 中应有固定的 amd64 清单摘要及 7 个通过长度和散列检查的文件。脚本不导入镜像，不验证服务能否运行。更新版本时同步审查运行时与检查脚本中的摘要。
- 扫描解包构建目录可排查缺件，但无法证明安装、首次运行或卸载成功。旧编辑器扫描会命中文档里的同名文字，须复查 `installed.legacyMarkers`。人工验证应单独留存记录。
