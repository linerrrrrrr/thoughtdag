# AGENTS.md

ThoughtDAG：把 LLM 对话变成无限画布上可编辑的思维 DAG（节点=一轮问答，边=上下文流）。React 19 + Vite + TypeScript 前端，Express 代理后端。状态：活跃开发中的开放原型（github.com/chenxiachan/thoughtdag）。

## 常用命令

```bash
npm run dev      # Vite 前端 (默认 5173)
npm run server   # LLM 代理 server.mjs (端口 3001，前端默认指向它)
npm run build    # tsc -b && vite build
npm run smoke    # scripts/smoke.mjs 冒烟测试
npm run lint
```

需要 `.env`（见 `.env.example`）：至少一把 LLM key（`ZHIPU_API_KEY` 免费档 glm-4.5-flash，或 `DASHSCOPE_API_KEY` 付费）。

## 架构

- `server.mjs` — 唯一后端文件：Express 代理，用 Vercel AI SDK（`ai` + `@ai-sdk/openai-compatible` + `zhipu-ai-provider`）调 LLM；含 agentic 网页搜索 + 行内引用（搜索后保证有综合回答）。
- `src/store/` — Zustand 全局状态。本机源码项目默认通过 `src/lib/disk-storage.ts` 读写项目内的 `local-data/data/thoughtdag.sqlite`，纯静态网页使用 IndexedDB。
- `src/components/` — 画布基于 `@xyflow/react`（React Flow）：`ThoughtNode`、`ThoughtEdgeView`、`SelectionToolbar`（框选可切换节点/线条；多选节点可整组改尺寸，位置不变；对齐直接执行并可撤销）、`focus-panel/`。
- `src/lib/api.ts` — 前端到 server.mjs 的调用层。
- `src/i18n/` — 中英双语。
- Markdown 渲染：react-markdown + KaTeX + highlight.js；PDF 附件用 pdfjs-dist。

## 约定

- 所有项目改动，包括功能新增、优化和问题修复，默认以 `codex/document-reading-overview` 为唯一活动开发基线；新功能分支必须从该分支创建。开始工作前核对当前分支及基线，不得自动切换到旧推进版工作目录或分支。`main` 暂保留原稳定版本；未经用户明确授权及验证，不得将开发基线合入或覆盖 `main`。
- `codex/development`、`codex/onlyoffice-documents`、`codex/document-chapter-management`、`codex/word-inline-equations` 及其未来的 `archive/` 归档分支均为历史冻结分支（开发约定）。保留其代码和提交历史；除非用户明确要求，否则不得基于它们开发、提交、合并、cherry-pick、恢复旧实现，或用于日常构建和发布。不得为归档而删除历史提交。
- 上述约定不等于 GitHub 服务端分支保护；仓库管理员应另行设置归档分支的更新及删除限制。
- 自动排版必须遵守箭头（上下文流）顺序。纵向排版时同一对话链同列、从上到下；横向排版时同链同行、从左到右。手动对齐与分布按实际选区执行，允许同链错开、位置逆序及节点重叠，不因这些情况拦截。端口按节点几何自动选择朝向，不能由接入口位置推断连接用途。
- 与用户交流用中文；代码标识符和注释保持英文。
- UI 文案（i18n、tooltip、toast、placeholder）不出现第三方品牌名。功能性标识除外：环境变量名、导入格式的身份（如 ChatGPT 导出文件）、实际数据源（arXiv、Semantic Scholar）。举例、推荐、宣传式的品牌提及一律用通称（"外部 OCR 工具""其他助手"）或扩展名（.docx）替代。

## 优化验收

- 做性能或交互优化前，写明用户的完整操作、预期改善，以及成本最可能转移到哪一步。复用这条路径的测试，核对主指标、受影响步骤的指标和已有的交互约定。
- 修改画布平移、可见节点渲染或返回编辑时，按[优化验收](docs/reference/optimization-checks.md)运行 `npm run perf:canvas`。用相同环境和样本对照改动前后的结果，保留已认可版本的基准以识别多次小幅退化。出现可重复的退化时，记录受影响的操作、幅度与取舍理由。

## 设计语言

- 集合浏览页按[页面层级规范](DESIGN.md#collection-pages)使用共享角色组织页面标题、结果分区、条目和辅助操作。新增产品主内容区时声明页面类型。运行 `npm run hierarchy:check`，按[集合浏览页验收](docs/reference/design-acceptance.md#集合浏览页的层级验收)复核实际渲染。

- 设置页正文的说明、标题与首项、同组行、相邻分区使用 [间距注册表](src/design-system/settings-spacing.json)。新设置页登记页面和样式绑定。修改数值后运行 `npm run spacing:sync`，`npm run spacing:check` 校验来源、间距层级与 CSS。维护步骤见[设置页间距](docs/reference/settings-spacing.md)。

- 应用光标统一登记在 `runtime/design-system/cursors.css`，主界面、桌面状态页和离线导出共用它。按钮、链接和输入框按原生语义接入。自定义点击、拖动、缩放、尺寸调节目标要在实际命中元素上选用已登记的 `data-cursor` 或注册选择器，按只读、禁用、拖动中等状态更新。运行 `npm run cursor:check` 查漏，`npm run test:cursor-gate` 复验构建拦截。
- 新增应用组件、渲染函数或独立 HTML 页面时，在 `src/design-system/typography-registry.json` 登记。普通文字继承所在界面的字号，显式字号使用语义角色。画布、弹层、原始文档和导出内容切换缩放方式时，在实际渲染元素上设置 `data-type-surface`，并在对应的 `typography-canvas.json` 或 `typography-interface.json` 登记。开发和构建会运行同一检查，`npm run test:typography-gate` 可复验外接输入坞漏接后的拦截。
- 新增、调整或审查应用 UI 时，使用项目技能 [thoughtdag-design-system](.agents/skills/thoughtdag-design-system/SKILL.md)，按工具、阅读、画布场景选择规则。
- [DESIGN.md](DESIGN.md) 说明视觉角色和组件组合；运行数值来自共享 CSS token。避免把当前局部差异直接升级为全局标准。
- 工具栏与卡片的显隐按 [入口状态规则](DESIGN.md#toolbar-and-card-visibility) 分类：区分打开态、持续设置、选区操作与直接动作；卡片切换保持工具栏结构稳定，覆盖即关闭旧卡片且不自动恢复。「节点／连线／分区」属于框选后出现的选区操作；分区不计入节点，单选和多选共用「选区属性」。
- 开发服务器的 `/design-system.html` 提供规范样张；按 [设计验收](docs/reference/design-acceptance.md) 检查实际功能。`npm run design:check` 检查基础 token 快照；确认变量变更后用 `npm run design:sync` 同步受管字段。
- Storybook 内的产品画布、浏览器和 Electron 共用产品样式入口和画布缩放逻辑。调整这些规则时，用 `npm run test:render-parity` 核对相同节点、主题和缩放下的实际渲染。运行环境见[跨入口验证](CONTRIBUTING_ZH.md#验证不同入口的呈现)。

## 编辑与退出（必遵守）

**短名称及节点/分区几何外点保存；连线属性修改即生效；长内容外点收起并保留会话草稿；Esc 只退出最上层，绝不提交待保存内容。发送、生成、授权、删除及其他配置提交必须明确触发。**

- 新增或修改输入、菜单、弹窗、侧栏前，按 [交互标准](docs/reference/interaction-contract.md) 分类并验收。
- 复用 `useDismissableLayer` / `useInlineEditDismiss`；编辑边界包含输入及动作按钮，不能给每个字段各写 blur 保存或另建全局 Escape 监听。
- 中文组合输入期间 Enter/Esc 无效；多行正文 Enter 换行；危险确认只由有焦点的按钮响应 Enter，默认焦点在取消。
- 草稿要能跨关闭/重开恢复（包括空草稿）；外点不能执行 API 副作用。画布与常驻工作面板可持续协同，不套用临时弹层规则。
