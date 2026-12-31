---
title: 画布如何向 AI 开放操作
description: 操作 Chat 和 Agent 节点，编排连线、模型、发送与追问，按段落审阅文档修改。
---

# 画布如何向 AI 开放操作

在主画布或侧聊里，可以要求 Agent 创建真实的 Chat 和 Agent 节点，设置模型、推理强度、位置和上下文，等待回答后接着问。Codex、Claude Code、Copilot 和 Pi 通过各自的工具通道进入同一执行端。每次调用都绑定原画布和正在执行的回合。普通 Chat、仅显式上下文模式和脱离画布的会话不接入这些操作。

## 发现接口

内置技能 `thoughtdag-canvas` 随源码和桌面程序提供。回合开始时注册两个画布入口，手册与具体参数按需读取。

有文件授权的回合还可直接调用 `canvas_files`。比如 `canvas_files({"action":"resolve","nodeNumber":6})` 只解析本轮已授权的附件。要浏览画布文件树，调用 `canvas_call({"action":"canvas_files","args":{"mode":"list"}})`，并遵守该操作的授权和审核流程。不要混用两组参数。

| 调用 | 用途 |
| --- | --- |
| `canvas_help({"action":"skill"})` | 操作原则、范围、执行顺序 |
| `canvas_help({"action":"conversations"})` | Chat、Agent、选择模型、等待与多步调度 |
| `canvas_help({"action":"canvas-guide"})` | 查询、坐标、排版、连线、历史及工作区 |
| `canvas_help({"action":"documents"})` | 定位段落、核对原文、审核与回读 |
| `canvas_help({})` | 列分组，再传组名查动作，传动作名查参数及例子 |
| `canvas_call({"action":"canvas_geometry","args":{}})` | 执行指定动作，读取本轮可用节点的几何信息 |

下文的动作名均放在 `canvas_call` 的 `action` 中，第二个字段 `args` 是参数对象。应用拒绝自行指定目标画布、伪造确认和字段拼写错误。侧聊的默认锚点是所属的主画布节点。用实际返回的节点编号。

## 选合适的操作

| 目标 | 动作和回执 |
| --- | --- |
| 新建独立 Chat 或 Agent | `canvas_models` 按 `kind` 查精确模型 ID 和能力，`canvas_create_draft` 一次建一个可见草稿，不发送 |
| 改模型和思考强度 | `canvas_model` 指定 `model`、`effort`、`fast`，用 `canvas_inspect` 核对生效值 |
| 移动和排版 | `canvas_transform` 设绝对坐标、相对位移和尺寸。`canvas_arrange` 手动对齐，`canvas_layout` 依上下文箭头排版 |
| 在现有节点间建线 | `canvas_edges` 指定上游和下游。继承传递历史，引用取单个来源，关联只画线。`canvas_preview_context` 核对未来输入 |
| 追问 | `canvas_continue` 在完成的问答后建继承草稿，再向新节点发送 |
| 留存已有问答 | `canvas_create_node` 用 `qa` 保存已有文字，不触发模型 |
| 改指定段落 | `canvas_read_paragraphs` 定位，再用最新版本和准确原文提交 `canvas_edit_paragraph` |

## 材料、导图与问答

| 工具 | 适合交给 AI 的工作 | 应用保留的决定 |
| --- | --- | --- |
| `canvas_list_nodes` | 找到本轮可以操作的对象 | 过滤范围，隐藏其他对话 |
| `canvas_read_mindmap` | 核对本轮根主题下的编号、标题、父子关系、评议与标记，也可读取谱系结构 | 仅限本轮明确引用或新建的图，省略已有正文与附件 |
| `canvas_edit_mindmap` | 建图、添加子主题、改标题、调整上级、关联、标记、分别折叠分支和正文、排版和提交谱系导入 | 验证当前画布、版本、环路、编辑锁和未授权的新成员。正文开合只返回显示状态。批量导入需确认 |
| `canvas_research` | 准备方案、定位主题、获准后启动、暂停、继续、停止、等待一轮完成、读回评议或定向追问 | 用户确定范围、模型、轮数和检索设置，启动许可限一次。只能读回本回合发起的讨论所生成且未经改写的记录，私有窗口上下文不随记录返回 |
| `canvas_read_node` | 核对编号、内容或文件元数据、版本 | 绑定真实节点身份。文件读取返回元数据，HTML 可附带已加载页面的统计 |
| `canvas_create_node` | 创建一份成果。新增 `kind: "qa"` | 决定节点结构、编号、落点、历史和保存。不运行新代码或再次发问 |
| `canvas_edit_node` | 按读取版本修改授权范围内的 Markdown 和代码 | 拒绝过期修改、覆盖草稿和改写问答 |
| `canvas_read_office` | 定位文档里的段落、单元格、形状或选区 | 确认文件与编辑器的当前状态 |
| `canvas_propose_office` | 给出具体修改建议 | 让人选择应用哪些改动，再验证目标 |

## 从材料到新节点

1. **发现**。运行时在启动线程时声明工具和参数。旧线程的工具定义不匹配时，使用编译后的历史开启兼容线程。
2. **定范围**。执行端绑定当前画布、发起节点和这次运行。范围来自发给本轮的材料、用户点名的编号和本轮新建的对象。摘要、局部摘录、材料正文里的 `#编号` 和工具写入的新问题不会自行扩大范围。
3. **取材**。AI 调用 `canvas_read_node` 读取 #20，拿到版本。文件只传编号和版本给下一步，应用按绑定关系找原件。无需把整份 HTML 和图片重新交给模型抄写。
4. **提交**。应用在写入前核对原件、版本、未完成编辑、运行状态和画布锁。创建独立的普通问答节点，写入第一版问题与答案，保留选区和已有节点位置。一个撤销步骤移除这次插入。
5. **确认**。写入保存队列完成后返回真实编号、回答长度、图片和链接统计。相同回合内重复投递同一个调用 ID 会复用结果。换一个调用 ID 就是另一笔操作。若界面已经改变但保存失败，回执明确标出，不能盲目重试。

从 #20 复制时，先用 `canvas_call({"action":"canvas_read_node","args":{"nodeNumber":20}})`，再把返回的版本原样填入 `canvas_create_node`。以下两例是该动作的 `args`，版本值是占位符。

```json
{
  "kind": "qa",
  "question": "给我 target 方法详解",
  "answerFrom": { "nodeNumber": 20, "revision": "<上一次读取返回的版本>" }
}
```

如果用户要求归纳或改写，AI 直接提供成稿。两种输入只能选一种。

```json
{
  "kind": "qa",
  "question": "如何比较两个窗口？",
  "answer": "先固定采样频率，再比较两个窗口内的变化幅度。"
}
```

问题和答案不能为空，分别最多 16,384 和 262,144 个 UTF-16 代码单元。另可提供 `displayName`。不接收目标画布、文件路径、原始节点对象、边、位置、模型、会话、运行参数或权限。正文超限会拒绝整次插入，不会截掉后半段。

### 哪些东西会跟着新问答走

- **回答**。复制保存的 Markdown 正文，或将本地单文件 HTML 节点转换为 Markdown。支持普通表格和带 TeX 注解的公式。脚本与交互不会保留，复杂排版与其他公式可能丢失。需要原样查看时使用原文件。若用户编辑过提供给模型的文字，工具只复制这份文字，回执标明 `edited-text`。空白版本也不会恢复被删去的原文。
- **图片与链接**。HTML 中的内嵌或同目录及下级目录 PNG、JPEG、GIF、WebP 随回答版本保存。最多 64 份不同图片，合计预算约 16 MiB。远程图、越界或不支持的图片不主动下载，尽量保留替代文字。受支持的本地文档链接仍依赖原目录，不读取、打包或校验目标。回执给出跳过的图片和链接数量。
- **来源**。卡片显示“材料转入”或“助手整理”。图片和本地链接基准目录不进入模型上下文、轻量索引或只读分享链接。画布、阅读器和离线 HTML 可显示已保存的图。纯文本复制和 Markdown 导出保留原始标记。完整工程副本包含回答资源和本地链接目录，分享前需留意。
- **后续对话**。新节点没有继承原会话、权限或模型记录。用户从它继续提问时，历史里有真正的这一问一答。来源只用于记录。接一条上下文边会改变后续请求，甚至把报告再发送一次，所以静态问答默认不连线。
- **回读**。同一回合可核对自己创建且内容仍一致的问答。用户改写后，工具不能借旧编号读到新内容。如需查阅其他历史问答，先用 `canvas_access` 请求相应范围。正常对话按原有图规则传递的上下文仍然有效。

## 预览、发送与回读

发送、删除、改线或改配置时，预览返回 `planId`。核对预览后调用 `canvas_apply`，应用按需让用户审核，在确认前后复查画布、目标及编辑状态。同一个计划只能用一次，有效期两分钟。取消后停止，过期后重新检查。若只要方案，保留预览即可。

发送单条已写好的草稿用 `canvas_generate` 的 `send`。批量协作先用 `canvas_build` 建图，取得临时键与真实编号的对应关系，再用 `canvas_dispatch` 发送。一次最多 20 个草稿，并发上限 4。依赖来自继承、引用和问题中提到的节点。上游失败、内容已变化或用户切换画布时，不再按旧计划启动后续任务。

用 `runId` 查询 `canvas_status` 或 `canvas_wait`。需要授权时等待用户处理，超时后继续等待同一任务，完成后用 `canvas_result` 读回本轮未经后续改写的回答。已发送的外部请求无法用撤销收回。当前回合已获哪些材料，可查 `canvas_context`。它不会返回其他对话的全文。

### 原文档局部修改

段号从 1 开始。按关键词或段号读取 DOCX、Markdown 卡片、UTF-8 Markdown 和纯文本文件。精确修改整段，或用 `match: "span"` 替换该段内唯一出现的一段原文。用户在界面审核前后差异。版本改变时停止写入。打开的 Word 文档通过 ONLYOFFICE 修改当前草稿，回执为 `applied-to-draft`。关闭的文档和卡片写回成功后返回 `written-to-canvas`。只读和复杂内容不强行修改。

## 实现与验证

| 责任 | 代码位置 |
| --- | --- |
| 工具声明、线程注册 | `runtime/agents/canvas-tools.cjs`、`canvas-actions.mjs`、`canvas-host.cjs` 和各运行时适配器 |
| 运行归属、保存与回执 | `src/lib/agents/agent-runtime.ts` |
| 范围、读取版本、参数校验和插入前复查 | `src/lib/agents/canvas-node-tools.ts`、`src/lib/agents/qa-node-tool.ts` |
| 草稿配置、预览和确认 | `src/lib/agents/canvas-draft.ts`、`src/lib/agents/canvas-operations.ts` |
| 连线、位置和批量建图 | `src/lib/agents/canvas-structure.ts`、`src/lib/agents/canvas-spatial.ts` |
| 发送、依赖调度和结果核验 | `src/lib/agents/canvas-run.ts`、`src/lib/agents/canvas-dispatch.ts`、`src/lib/agents/canvas-workflow.ts` |
| 段落、文档版本与审核 | `src/lib/agents/canvas-paragraphs.ts`、`src/lib/agents/office-tools.ts`、`runtime/status-pages/native-office-bridge.js` |
| 普通问答写入、位置与撤销 | `src/lib/answered-node.ts` |
| 本地报告转换与版本资源 | `src/lib/html-material.ts`、`src/lib/answer-assets.ts` |

运行 `npm run test:agent-canvas-nodes` 校验内置技能、传输、权限、对话、调度、布局、段落和重复调用。`npm run test:office-agent` 检查 Office 文档，`node scripts/test-office-agent.mjs --native` 检查真实编辑器。`npm run test:agent-qa` 用隔离画布验证大于 2 MiB 的 HTML 样例、取消、版本冲突、图文显示、保存重开、追问和重新生成。这些测试默认使用脚本模拟模型，不依赖真实账号。

装有 Codex 命令行时，可运行 `npm run test:agent-canvas-http`。测试会在不同端口启动隔离的画布和本地代理，使用真实客户端、临时目录和本机模拟模型，无需登录，也不调用付费模型。它从 #6 的侧聊发起两次经确认的提问，核对主画布上的 #9 Agent 与 #10 Chat、思考强度、上下文继承和工具限制。最后从 SQLite 重载，检查节点位置、两份回答与继承线。可用 `THOUGHTDAG_TEST_CODEX_MODEL` 指定同时支持 `low` 和 `high` 的模型编号。

用 `npm run dev:vite-server -- --port 5180` 指定其他前端端口时，启动器会把端口传给本地代理。自定义启动器须把 `VITE_PORT` 设为实际前端端口。若模型连接检查返回 403，先核对端口和工作区，再确认前后端使用同一份代码和数据根。用 `npm run test:dev-vite-server` 检查启动参数。
