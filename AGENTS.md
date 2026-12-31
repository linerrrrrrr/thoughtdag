# ThoughtDAG

- 用中文与用户交流，代码标识符和注释用英文。
- 接续任务或协调并行改动时，先看 [Agent 留言板](docs/.agents/board.md)，再核对当前工作区。交接时更新对应条目。
- `main` 是唯一活动分支，开发、验证和发布均以它为准。仅按用户明确要求创建长期并行分支。`archive/2026-12-12/` 标签仅供追溯，未经明确授权不得合并、恢复旧实现或用于构建、发布。
- 保护[用户数据与凭证](docs/zh/reference/privacy-storage.md)。测试用隔离数据，未经授权不读取、外发或清理私人材料。不得提交用户数据、密钥或构建产物，不把本机路径写入产品。
- 按需查[开发环境](CONTRIBUTING_ZH.md#开发环境)和[模型连接](docs/setup_ZH.md)。提交前[按改动选择验收](CONTRIBUTING_ZH.md#按改动选择验收)。

## 文档编辑与发布

- AI 用 HTML 制作卡片，交接时用 `dom-to-pptx@2.1.3` 生成可编辑的 PPTX，直接在右侧用 ONLYOFFICE 打开，左侧聊天常驻。AI 再次修改前，先把当前 PPTX（含用户尚未保存的编辑）转回 HTML，以此为底稿修改并回写同一张卡片，保留用户未要求改动的内容和布局。
- DOCX、XLSX、PPTX 交互编辑只用 ONLYOFFICE，不引入第二套编辑器或回退开关。服务未配置或连接失败时明确提示，提供重试、只读和导出。保留轻量预览、解析、生成、索引及历史兼容。
- 文档服务配置跟随当前 Electron 用户目录，模式和草稿跟随数据根。按[目录与归属](docs/reference/office-server-deployment.md#storage)和 [office-paths.cjs](runtime/office-paths.cjs) 兼容旧布局并检查冲突。用户明确安装或切换且健康检查通过后才发布配置。
- 跨版本仅可显式共用服务进程，各自保管连接和回调端口。严禁从体验版、其他版本或构建缓存探测密钥，禁止复制托管状态。清理应用前核实外置服务和数据卷归属。
- 发布前完成[干净 Windows 离线安装](docs/reference/office-suite-windows.md#干净系统检查步骤)、编辑保存、异常恢复、性能、保真、功能整合及[再分发合规验收](docs/reference/office-suite-validation.md#发行前决策)。

## 编辑与退出

新增或修改输入、菜单、弹窗、侧栏时，先按[场景决策表](docs/reference/interaction-contract.md#场景决策表)分类，复用[共享退出机制](docs/reference/interaction-contract.md#实现入口)，按[交互标准验收](docs/reference/interaction-contract.md#必须验收)。常驻面板保留画布协作。

- 输入和操作按钮共用一个编辑区，禁止逐字段 blur 保存或另设全局 Esc 监听。
- 卡片「名称与摘要」和长正文外点保留会话草稿（含空值），明确保存才提交。卡片两字段一起保存，按 Esc 丢弃本次草稿。
- Esc 只退最上层，绝不提交。中文组词期间 Enter/Esc 不触发操作。
- 发送、生成、授权、删除、配置提交须明确触发，外点不得调用有副作用的 API。确认框内 Enter 只激活焦点按钮。删除确认默认聚焦「删除」或「合并并删除」，其他危险操作默认聚焦「取消」。

## 按任务查阅

- 在当前画布创建 Chat 或 Agent、设置推理强度、连线、排版、发送与追问、按段落改文档时使用 [thoughtdag-canvas](.agents/skills/thoughtdag-canvas/SKILL.md)。运行中的画布 Agent 通过 `canvas_help` 和 `canvas_call` 操作。开发代码和演示不需要操作用户的真实画布。
- 排查反复返工、评估模块边界或做架构重构时使用 [thoughtdag-architecture](.agents/skills/thoughtdag-architecture/SKILL.md)。仅要求评估时保持只读。
- 新增、调整或审查应用 UI 时使用 [thoughtdag-design-system](.agents/skills/thoughtdag-design-system/SKILL.md)。按需查[可见间距](docs/reference/visual-spacing.md)、[字号与缩放](DESIGN.md#registering-application-typography)、[光标](DESIGN.md#cursor-registration)、[设置页间距](docs/reference/settings-spacing.md)。修改共享样式入口或画布缩放逻辑时做[跨入口验证](CONTRIBUTING_ZH.md#验证不同入口的呈现)。
- 设计间距一律按[可见边缘](docs/reference/visual-spacing.md#有框与无框)验收。两端各自判断，有框或有底量外缘，无框无底量笔画。命中区、布局框另验。更换测量方式时，先固定原界面的像素基准，按原效果校准，未经明确要求不改变疏密。回归基准独立于运行时样式和注册表。
- UI 文案同步中英文，包括提示、通知和占位符。第三方品牌仅用于环境变量、导入格式身份、实际数据源等功能标识。示例和推荐用通称或扩展名。
- 画布演示、方案对比用 [thoughtdag-canvas-demo](.agents/skills/thoughtdag-canvas-demo/SKILL.md)。先用 `npm run -s demo -- --inspect` 核对来源，再用同一方案和来源运行 `--live`、`--verify`。保留已存尺寸，临时新建节点走产品创建逻辑。[本机历史回放](scripts/canvas-demo/README.md)须用户明确要求，勿分享地址或窗口。
- [自动排版](docs/zh/guides/canvas-projects.md#整理布局)遵守上下文箭头，同链纵向同列向下、横向同行向右。手动对齐与分布按实际选区执行，允许同链错位、逆序和重叠。[批量改尺寸](docs/zh/guides/canvas-projects.md#对象格式面板)保留各节点位置。
- [排线](docs/reference/edge-routing.md)只改显示，不从端口位置推断连接用途。区分自动规则、本机偏好和仅影响预览的示例布局。设置按可见效果命名，行为变更同步双语文案、[交互标准](docs/reference/interaction-contract.md)、[设计验收](docs/reference/design-acceptance.md)和[实际画布测试](scripts/test-edge-port-routing-ui.mjs)。
- 性能或交互优化前写明完整操作、预期改善和可能转移的开销。沿同一路径复测主指标、受影响步骤和交互约定。改动平移、可见节点渲染或返回编辑时，在同环境、同样本下对照[画布基准](docs/reference/optimization-checks.md#普通画布基准)，保留已认可的基准。记录可复现退化的操作、幅度和取舍。
