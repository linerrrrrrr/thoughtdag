# 本机文档服务部署与核验

2026-12-12，Windows x64 工程测试。服务器模式使用 [ONLYOFFICE Document Server 官方容器](https://github.com/ONLYOFFICE/Docker-DocumentServer)，只接受本机的 Linux 容器引擎。选择容器是为了复用同一套官方镜像、入口脚本和依赖。原生安装包需要按宿主系统分别管理服务及数据库，本轮没有验证该路线。另在 Windows 11 专用虚拟机复用已有容器引擎，完成了[离线导入、真实回调及三格式往返编辑](office-live-validation.md)。

## 操作和权限

1. 在设置中检查运行环境。仅使用本地模式时不自动执行容器命令。缺少引擎时，本地编辑仍可使用。程序不自动安装系统组件、提权、启用虚拟化或重启电脑。
2. 对已有的外部服务配置只作连接测试。专属部署只接受本地 Unix 套接字或 Windows 命名管道，拒绝远程上下文、非 Linux 容器及本轮未支持的处理器。实际部署要求引擎提供 Docker CLI，并允许当前用户操作。
3. 用户明确选择在线获取或离线安装。应用随机选择回环端口，生成专属密钥和资源名，按镜像摘要配置四个卷，分别保存服务数据、缓存、日志和字体。服务只向宿主回环地址发布 HTTP 端口。专用回调端口需要容器访问，按部署配置监听系统网卡。它只提供带凭据的文件下载和签名回调，不能访问应用控制接口。企业防火墙需另行核验。
4. 先检查容器的启动阶段和 HTTP 健康，再发布宿主连接配置。设置页切换到文档服务器前，须关闭所有可编辑会话并处理未决草稿，单纯的阅读预览可以保留。维护期间不能切换模式。停止、升级、重启或卸载前先切回本地模式。当前选中服务器时可重新启动已停的专属实例。
5. 新版本使用新的专用卷。更新期间保留原服务，候选启动失败会清理候选并继续使用原配置。成功后停止前一代服务，保留其卷到下一次升级或卸载。画布正式文件和恢复草稿保留在宿主。服务内自行追加的字体与其他定制文件并未跨代迁移。
6. 卸载前核对随机所有者标记、代号、容器 ID、镜像、端口和卷。发生冲突时中止，避免误删同名资源。卸载不会删除镜像缓存、全局容器配置、画布文件或应用草稿。引擎管理员有权读取容器环境中的密钥，请勿在不可信主机上部署。

## 构建与离线资源

构建机联网执行以下命令。第一条只向镜像仓库下载固定版本的资源，第二条使用注入的容器命令执行器。有完整资源时还会实际生成并校验离线导入归档。

```sh
node scripts/stage-office-server.mjs all
node scripts/test-office-deployment.mjs
node scripts/test-onlyoffice-service.mjs
node scripts/test-office-settings-ui.mjs
```

以[镜像清单锁定文件](../../runtime/office-image.mjs)为信任源，固定 `onlyoffice/documentserver:10.0.0.1` 的索引 SHA-256 为 `ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3`。可以将第一条命令末尾的 `all` 换成 `amd64` 或 `arm64`。离线扩展位于 `node_modules/.cache/thoughtdag-office/office-server/<架构>/`。Windows x64 原生验证包在 `THOUGHTDAG_BUNDLE_OFFICE_SERVER=1` 时将 `amd64` 扩展复制到程序载荷的 `office-server` 目录，和 `server.mjs` 同级。构建缓存不纳入 Git。当前尚未签发单独的扩展安装包。

| Linux 架构 | 平台清单 SHA-256 | 实际生成的未压缩外层归档字节数 |
| --- | --- | ---: |
| amd64 | `bff1a9fd46f2b79ada776fd0447c3fccf66cbf44c1996ec9316efa8ac4ee3fd5` | 943379456 |
| arm64 | `22fc0082188a4785f0b66a47d7d8bbc84af1031837e45f8e951c777aaf957c6b` | 946611200 |

两套资源均从官方镜像仓库实际下载，逐项核对了索引、平台清单、配置及六个压缩层的 SHA-256。导入前重新校验清单和内容，按本地生成的无标签索引构造 OCI 归档，校验通过后才调用镜像导入。在线路径使用[按摘要拉取](https://docs.docker.com/reference/cli/docker/image/pull/)，离线路径使用[本地归档加载](https://docs.docker.com/reference/cli/docker/image/load/)。导入或拉取后校验操作系统、处理器架构和引擎实际返回的 ID。只接受锁定的配置摘要或对应的平台清单摘要。按已核验的 ID 创建容器并指定 `--pull never`，保留该 ID 用于后续归属检查。

## 验收边界

- 实测覆盖两个平台资源的下载、清单、归档校验和、层长度和无标签索引。模拟接口覆盖环境识别、同源权限、端口占用、启动与停止、失败回滚、资源冲突、当前模式保护及清理。文档服务协议测试使用真实 OOXML 字节和模拟回调。
- 浏览器用例使用真实应用、文档会话和设置持久化，模拟编辑器、健康探测及部署接口。打开 DOCX 时全局切换不可用，关闭后可切换。目标探活失败时原设置保留，恢复后可重试。安装与卸载默认聚焦取消，取消时没有部署请求。中文和英文、深色和浅色及 320 像素窄屏截图与结果保存在 `local-tests/office-settings-ui/`。
- [专用沙盘实测](office-live-validation.md)覆盖 Linux amd64 镜像 ID 解析、离线资源部署、停止、启动、重启、回调、桌面应用双向切换、三格式写回及专属资源卸载。测试期间没有断开虚拟机网卡。物理断网、联网拉取、升级失败回滚、服务模式异常恢复及 arm64 运行仍待实测。
- [上游源码及许可](https://github.com/ONLYOFFICE/DocumentServer)和[官方授权与商标说明](https://www.onlyoffice.com/blog/2026/05/onlyoffice-license-and-trademark-policy)列出社区版 AGPLv3 和商业许可路线。正式分发前仍需逐项核对对应源码、通知、署名、商标、组合发布方式、字体和镜像内第三方依赖。应用本身的 MIT 许可不能替代这些核验。本次本地工程验证不代表取得了分发许可。ONLYOFFICE is a trademark of Ascensio System SIA.
