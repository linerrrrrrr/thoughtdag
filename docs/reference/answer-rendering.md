---
title: 回答渲染契约
description: 原始回答、流式呈现、版本引用与阅读宿主的职责边界。
---

# 回答渲染契约

本规范约束交互式回答的语义与宿主职责。实现入口是 `src/components/Markdown.tsx`，节点回答使用 `AnswerMarkdown`，普通 Markdown 材料使用 `Markdown`。视觉角色与交互规则继续以根 `DESIGN.md` 和 [交互标准](./interaction-contract.md) 为准。

## 原文与语义

1. Store、上下文、复制、编辑和 Markdown/JSON 导出保留完整原始 Markdown。渲染器不向数据层写 HTML，也不为了展示重写回答版本。
2. 流式传入完整累计文本。不可先取最后若干字符再解析，否则会丢失代码围栏、表格表头、列表和链接定义。可见长度交给现有滚动窗格管理。
3. 流式与完成态共用 GFM、数学公式、代码、安全清理、本机路径、源码位置映射等语义。尚未闭合的语法允许暂时表现为普通文字；新片段到达后重新解析。不得为了“看起来完整”改写原文或凭空补标记。
4. 继续保持 `rehypeRaw → rehypeLocalFiles → rehypeSanitize → source positions → 引用等扩展 → highlight / KaTeX` 的现有安全边界。新的流式分支不得跳过清理或直接注入未经清理的 HTML。
5. `AnswerMarkdown` 依据所选版本取得网页来源、Agent 工作目录与可视结果。流式期间 `activeWebReferences` 不绑定旧版本来源，`activeCodexVisuals` 不借用旧快照；引用和可视结果按现有生成管线在完成时结算。流式出现 `[1]` 并不证明此时已有可点击来源。

## 阶段与宿主策略

| 内容 / 阶段 | 语义入口 | 图形策略 | 滚动与状态归属 |
| --- | --- | --- | --- |
| 节点回答，生成中 | `AnswerMarkdown` | `deferred`：明确显示生成状态，暂不启动 Mermaid 绘图 | 节点或详情的既有 answer pane；共享 `useStreamFollow` |
| 节点回答，完成/中断后 | `AnswerMarkdown` | 画布仍为 `placeholder`；详情/阅读器按宿主绘图 | 阅读/编辑位置由 `MarkdownViewportAnchor` 管理 |
| Agent 的 message / liveAnswer | `AnswerMarkdown` | 生成中自动 deferred；完成后仍按所在宿主 | 活动时间线保持自身滚动、顺序、折叠与去重 |
| 画布聊天回答 | `answerForCanvas` 后进入 `Markdown` | live 使用 deferred，完成恢复原策略 | 保留 CanvasChatTurn 与节点别名适配，不伪造 ThoughtData |
| 用户问题、Markdown 材料 | `Markdown` / `HighlightedMarkdown` | 由材料用途决定 | 保留问题列表编号、材料身份与各自编辑会话 |
| 终端、diff、编辑器源码、Notebook 代码输出 | 对应原文/代码组件 | 不适用 | 不强制转为回答 Markdown |

`isLoading` 包括流结束后的会话接管等处理阶段；不能等同于“此刻一定还有 token 到达”。`restreaming` 表示重生成尚未收到新正文，宿主必须保留既有旧答案遮蔽逻辑。活动、工具执行、授权等待和空答案不能被渲染器推断成正文。

## 阅读位置与几何

- 完整节点和详情复用 `ConversationSplit` 的 `[data-conversation-split-answer]`。不在正文内再加隐蔽的纵向裁切窗格。代码和表格仍可局部横向滚动。
- 跟随只移动当前答案窗格，不能移动全页、画布相机、问题区或固定的 header/footer，也不能把测得的流式高度写成新的用户几何。
- 向上滚轮意图立即暂停，包括正文尚短、暂时没有滚动距离时；键盘、触摸和滚动条路径也需保持阅读意图。回到实际文本尾部才恢复。横向滚轮和修饰键缩放保持原行为。
- `getBoundingClientRect()` 属于屏幕坐标；`scrollTop` 属于宿主布局坐标。按实际滚动宿主的 `offsetHeight / rect.height` 换算，不能把阅读面板的固定密度换算直接用于画布。
- 内容或窗格尺寸变化由 ResizeObserver 触发跟随；暂停期间不因新的文本、图片或分隔比例抢回位置。条件 DOM 重挂载时重绑，关闭时清理监听器、观察器和动画帧。
- 阅读/编辑锚点与流式跟随不能同时强制定位。完成时的工作摘要、引用和异步图形可能改变前方高度，必须实测中段阅读位置；不以原文相同推断位置自然稳定。

## 性能与验收

目标用户路径：打开一个正在生成的节点，边接收边读格式化正文，向上查看前文，再返回尾部；在详情与画布之间切换，最后完成或停止生成。改善指标是生成中的可读性与阅读位置稳定性。新增成本主要位于每次累计文本变化时的解析与布局，以及图形延后到完成时的布局。

现有 store 使用 100ms leading/trailing 合并，不是严格每秒十次提交。`memo` 跳过未变化的 props，不构成增量 AST。先保持语义一致；如真实长文存在可重复退化，再独立评估稳定片段缓存或调度，并同时验证 source mapping、引用、公式与结束时重排。

基础回归为 `npm run test:answer-stream-ui`：隔离 Vite 与本地 SSE 合成数据，在真实请求结束前断言格式、完整原文、跟随/暂停、缩放、版本引用和 Stop。需要可运行的 Chromium，可用 `CHROME_PATH` 指定。`npm run build` 的现行门禁、针对性 lint、既有 splitter/focus/citation/Agent 回归和同机 `npm run perf:canvas` 对照按变更范围执行。跨入口验证见贡献指南；未执行的检查必须明确列出。

生命周期回归覆盖内容自适应卡片、生成失败和生成中的画布切换。压力测试用合成 SSE 记录并发长回答的显示延迟、滚动和完成时的阅读位置。设置 `CHROME_PATH` 后在项目根目录运行以下命令。两项报告默认可写入本地验收目录。

```bash
node scripts/test-answer-stream-lifecycle-ui.mjs . local-tests/answer-stream/lifecycle.json
node scripts/benchmark-answer-streaming.mjs local-tests/answer-stream/pressure.json
```

生命周期回归可指定参考源码目录并加 `--baseline` 检查旧行为。压力测试默认按 1、3、5 个并发节点采样，`TD_PRESSURE_COUNTS` 可指定并发数，`TD_PRESSURE_PROFILE=1` 会保存浏览器 CPU 分析数据。

## 仍然独立的边界

材料阅读器的相关对话 rail 有自己的 `restreaming` 与滚动状态治理工作，活动时间线有独立的跟随控制。统一回答语义不会自动统一这些状态机。离线 HTML 的 `canvas-html-content.tsx` 有独立静态管线与资源/CSP 约束，不能把本次 UI 改动宣称为离线导出渲染重构。后续迁移分别准备样本和回归，保持读取旧项目与备份兼容。
