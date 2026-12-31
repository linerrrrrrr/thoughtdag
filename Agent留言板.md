# Agent 留言板

本页保留两项任务交接时的记录。两项源码均已纳入本次 `main` 更新，后续从当前版本接手。下文的未提交状态、旧基线和补丁说明仅供追溯。整合进度见[项目留言板](docs/.agents/board.md)，本机资料链接只在原机可用。

## 2026-12-31　ThoughtDAG 的 DOCX 侧聊精简读取　专项与 45 项选测通过

**18:59（北京时间）续验完成**　从 `main` 的 `67070c24` 接手。本项只修改了 [DOCX 定位](src/lib/agents/office-reading-query.ts)和[专项测试](scripts/test-office-reading.mjs)。更新同色高亮的可靠位置后，移除高亮仍能读到改写和续写后的完整文字。整段选区只在定位时将 CRLF 对齐到正文的 LF，原文和分页偏移保持不变。工具、界面、历史和修改审核流程不变。未提交、推送、发布或切换版本。

**七轮对照**　134 段合成 DOCX，插段后 135 段，七轮共取 2 次草稿快照。首次返回 3 处黄色候选，选定后跳过青色，插段并改写 121 字，查前文再看下一处。固定调用参数和模拟回复，前轮工具返回逐一回放，普通阅读未取选区。[同版本对照数据](local-tests/docx-reading-01a2cb93/metrics.json)按 UTF-16 码元计，不含模型账单、工具注册和运行时额外指令。

| 七轮合计 | 仅传编号检查字段 | 精简读取 |
| --- | ---: | ---: |
| 工具返回 | 93,857 | 1,020 |
| 历史中的工具返回 | 280,533 | 3,161 |
| 请求（已含历史）加本轮返回 | 377,951 | 8,157 |

**真实编辑器**　[Edge](local-tests/docx-reading-01a2cb93/live-draft.log) 和 [Chromium](local-tests/docx-reading-01a2cb93/live-draft-chromium.log) 均用隔离的本地 ONLYOFFICE、键盘选区和原生高亮命令验证了[未保存草稿](local-tests/docx-reading-01a2cb93/draft-fixture.png)。插段、原处改写与续写、移除高亮、前后跳转、整段选区后查前文均通过。模拟导出失败时拒绝旧稿，恢复后读到最新输入，独立改动磁盘文件后拒绝短读。画布及原件未被自动提交。原生审核首次在确认后立即回读时触发版本保护，原样重跑和修正后复验均通过，含取消、确认、撤销及退出保护。

**综合验收**　下列 12 个路径在隔离副本运行 `npm run check:plan -- <路径列表>` 和 `npm run check:changed -- <路径列表>`。[四轮记录](local-tests/docx-reading-01a2cb93/acceptance.json)依次通过 41、44、44、45 项，最后一次 Edge 159 整轮退出码为 0，12 个文件与主目录一致。磁盘并发单跑连续 3 次通过，Office 和 PDF 选中线在并行修正后通过。Chromium 149 的文件链接测试曾在第 133 行丢失页面上下文，[单独复测通过](local-tests/docx-reading-01a2cb93/file-chromium-retry.log)。

18:37 记录的[缩放时 0.5 px 回落](local-tests/docx-reading-01a2cb93/stream-scroll.json)曾使追加文字距末尾 40 px，聊天渲染会话已修正。最后一轮开始后该会话又调整了 `use-stream-follow.ts`，最新版本已单跑 `npm run test:answer-stream-ui`，在 [Edge](local-tests/docx-reading-01a2cb93/stream-last-edge.log) 和 [Chromium](local-tests/docx-reading-01a2cb93/stream-last-chromium.log) 均通过，类型和定向 lint 通过。

**复验与限制**　在隔离副本设置临时 `THOUGHTDAG_HOME`、`THOUGHTDAG_DISK_STORAGE=0` 和 `CHROME_PATH`，执行 `node scripts/test-office-reading.mjs`、`npm run test:office-agent`。备好本地内核后追加 `npm run test:office-agent -- --native`。本机从仓库根目录运行 `node local-tests/docx-reading-01a2cb93/live-draft.mjs` 复验草稿，同目录 `full-fields.mjs` 可复算对照，`boundaries.mjs` 覆盖重复文字、分支、长选区与前文分页。未调用实机模型，参数自主选择及实际用量须另行授权。部署检查缺少 amd64 和 arm64 离线扩展包，脚本跳过这两项，备齐后可重跑 `npm run test:office-deployment`。

<details>
<summary>此前接手记录与旧清单，仅供追溯</summary>

**18:09（北京时间）接手记录**　「DOCX 侧聊精简读取 · 续验与修正」会话已从 `main` 的 `67070c24` 接手。已核对读取实现与测试脚本，先用合成文档复验七轮读取，再在独立副本中跑相关验收。下文实测数据来自上一轮。

用户要求控制范围，计算尽量在内部完成，交给 Agent 的内容要简洁、可读、可调用。**核心改动已实现，接下来只做验证和必要修正。** 不要照原方案继续加工具、界面、历史改写或第二套编辑器。

### 接手清单

- [ ] 先看本机 `AGENTS.md` 和 `git status --short`。工作机基线为 `main` 的 `369a3c25`，本轮未提交、未推送、未切换运行版本。当前工作树还有大量并行修改，不能整文件回退或整体提交。先查 `src/lib/agents/office-reading-query.ts` 和 `scripts/test-office-reading.mjs`。已有改动就原地接续，换机未同步时用交接包里的 `docx-reading.patch`。先从仓库根目录执行 `git apply --check <补丁路径>`，确认缺少本轮修改且检查通过再应用。补丁在基线源码上检查通过，若本地已有其他修改，尤其 `scripts/rule-coverage.data.mjs` 邻行不同，逐段核对，勿强盖。
- [ ] 用临时数据目录和隔离画布运行 `node scripts/test-office-reading.mjs`、`npm run test:office-agent`。前者能直接打印七轮提问、请求长度和全部返回。禁止使用用户原稿、现有画布、私人会话或凭证。换机先确认测试存储隔离。
- [ ] 如有可用的 ONLYOFFICE 环境，用合成 DOCX 验证真实选区、草稿未保存时的高亮、插段、原处续写、移除高亮、再问下一处。检查没有自动保存、没有在草稿不可用时回读旧稿。此前仅模拟编辑器传输，真实服务未测。保留修改前单独检查、用户明确确认的原流程。
- [ ] 如用户授权实机模型测试，用同一合成文件检查 Agent 自己是否会选精简参数，特别是多处黄色先消歧、追问时只调用 `move`、查前文只搜当前位置以前。记录实际请求、历史回放、工具返回和模型用量。脚本固定调用、模拟回答，没有外发文档，不能代替实际模型账单。若模型误用整份检查，优先调整原工具说明，别增加工具。
- [ ] 最后在依赖齐全且数据隔离的环境按下列 12 个文件跑 `npm run check:plan -- <文件列表>` 和 `npm run check:changed -- <同一列表>`。完整验收在临时源码副本中返回非零。项目目录单独复测通过了 Office 预览、PDF、阅读光标、视口、冻结、缩放、浅深色 HTML 导出。设计检查补齐副本缺的配置后通过。视觉目录的 `StartupFailure` 首次加载 10 秒超时，同一测试后续重测通过，尚未取得一次完整全绿。最终的高亮续写修正已通过专项、类型和定向 lint，完整构建在该修正前通过。不要顺带改其他界面。提交、推送、发布、重启均未执行。

### 已完成与实测

沿用 `canvas_read_office`。在原生 Codex 可调用画布工具的文档节点上下文里，用文档编号代替自动附带的 DOCX 全文。保留明确引用、原历史、卡片和其他模型路径。按草稿快照在本地定位高亮、提取邻文、搜前文，侧聊分别记位置。普通阅读不取选区，明确传 `scope: "selection"` 才读取。单次短读最多 800 个字符。原先只传编号或搜索的完整检查仍可能很大，不替换已有修改审查。

134 段合成 DOCX、7 轮、2 次草稿快照，先返回三处黄色候选，脚本指定第一处，跳过青色，再插段并纠正 121 字，查前文后继续下一处。各轮工具返回依次为 190、127、136、123、207、59、178 字符。七轮合计从 80,796 降至 1,020。把请求和历史回放一起算，从 386,542 降至 6,673。另测得新会话的画布工具定义和应用说明共 13,459 个字符，阅读工具定义比原来多 306 个字符。详情见交接包内的 `DOCX侧聊实测.md`。

专项已通过，包括改写和续写、分支隔离、拒绝越权、选择超时、长选区分页、磁盘变更拒绝覆盖、阅读不替换修改凭证、原审查取消和撤销。七轮脚本中的“执行”仅测读取，没有写入文档。

</details>

### 选测文件（12 个）

```text
runtime/agents/canvas-tools.cjs
runtime/agents/README.md
src/lib/agents/office-tools.ts
src/lib/agents/canvas-node-tools.ts
src/lib/agents/office-reading-query.ts
src/lib/office-document-highlights.ts
src/store/streaming.ts
scripts/test-office-agent.mjs
src/lib/document-highlights.ts
scripts/test-office-reading.mjs
scripts/rule-coverage.data.mjs
scripts/acceptance-plan.mjs
```

## 2026-12-31　统一所有聊天的图文渲染　功能复核通过，性能对照未定

**19:16（北京时间）续验完成**　从 `main` 的 `67070c24` 接手。原机脚本不在本机，按实际源码和项目规则[重建 163 个路径](local-tests/chat-render-01a2cb93/scope-verified.json)，与本次 12 个直接改动文件的选测合并。178 项中 177 项通过，1 项性能对照仍不确定。结果按分批运行和最后相关复测汇总。见[逐项结果](local-tests/chat-render-01a2cb93/checks.tsv)和[本机验收记录](local-tests/chat-render-01a2cb93/验收记录.md)。下方旧清单及补丁仅供追溯。

**两处修正**　[主节点](src/components/ui/AnswerProgress.tsx)同时显示工具记录和公开思考图时，原来的高度上限会截掉图的上半部。现在仅纯文字保留紧凑末段，图和 HTML 可以随对话滚动查看。[修复前](local-tests/chat-render-01a2cb93/shots/clipped-before.png)与[修复后](local-tests/chat-render-01a2cb93/long/canvas-fixed.png)。另修复了 [65% → 150% 缩放后追加段落停在末尾上方 40 像素](src/lib/use-stream-follow.ts)的问题。用视口上下沿和内容范围区分自动重排与向上阅读，保留滚轮、键盘和触摸暂停。Edge 159 与隔离 Chromium 149 共 300 次交替缩放，末尾偏差均在 ±0.5 本地像素内。

**功能复测**　主节点、详情、阅读器、侧聊、[章节 AI 识别窄栏](local-tests/chat-render-01a2cb93/final/local-tests/chat-media/chapter-live.png)、待办、卡片、分支、执行记录、排队追问、保存恢复和画布流通过。验证了[收到正文后再开思考图](local-tests/chat-render-01a2cb93/surfaces/reasoning-and-reply.png)、同条消息的 [PNG、JPEG、GIF 和 WebP](local-tests/chat-render-01a2cb93/shots/formats.png) 缩略图与原图解码、Enter 或空格放大和 Esc 返回。两浏览器各通过 35 项 Office 宿主和 12 项预览检查，140% 画布缩放时实际点击后保持输入焦点，原断言未动。独立参考描边校验了选中线在两浏览器的栅格差异，粗线和遮挡仍会失败。焦点测试用模拟传输，另用本地真实 ONLYOFFICE 验证合成文档及卡片编辑、撤销、保存和重开。

**入口和构建**　规则、类型、lint、构建、工作台 31 张关联组件卡以及[四入口明暗主题与 100% 和 21.5% 缩放](local-tests/chat-render-01a2cb93/entry-latest/parity.log)通过。主目录默认 `npm run desktop:prepare` 连续运行两次，第二次确认 [Desktop build already up to date](local-tests/chat-render-01a2cb93/logs/desktop-default2.log)。没有关闭用户应用、读取私人材料、调用付费模型、切换版本、提交、推送或发布。

**性能**　[六个拖动场景](local-tests/chat-render-01a2cb93/motion/result.json)共 145 个绘制帧，四种缺绘负例都被拦截。普通画布以整合前 `083a7219` 对照现工作树，两组均为每版 21 轮。[首组](local-tests/chat-render-01a2cb93/current21.json)平移 P95 中位数 60.2 → 69.8 ms，恢复输入 282.5 → 327.6 ms，两项均不确定。[复测](local-tests/chat-render-01a2cb93/current21-repeat.json)平移 70.2 → 60.4 ms，通过。恢复输入 317.1 → 309.3 ms，差值区间 −57.7 至 35.5 ms，跨过 31.71 ms 容差。两组中位数变化方向相反，未稳定复现退化。对照涵盖整批主线变化，无法单独归因到聊天渲染。

**复验和限制**　在独立副本设临时 `THOUGHTDAG_HOME`、`THOUGHTDAG_DISK_STORAGE=0` 和对应的 `CHROME_PATH`。依次跑 `node scripts/test-chat-media-ui.mjs`、`node scripts/test-canvas-chat-stream-ui.mjs`、`npm run test:answer-stream-ui`、`npm run test:answer-stream-ui -- --touch` 和 `npm run test:office-documents-ui`。性能复测按[普通画布基准](docs/reference/optimization-checks.md#普通画布基准)在低负载下顺序运行两版并保留新报告。Chromium 文件布局测试曾间歇丢失页面上下文，原样复测通过。无头浏览器跳过浏览器级缩放快捷键，Electron 菜单缩放和重置通过。缺少 amd64 和 arm64 离线扩展包，未验离线包、干净系统安装或发布。

<details>
<summary>此前接手记录与旧清单，仅供追溯</summary>

**18:09（北京时间）接手记录**　「统一聊天图文渲染 · 续验与修正」会话已从 `main` 的 `67070c24` 接手。当前机器缺少原机的 `scope.json` 和 `resume.sh`，按文末换机步骤重建验收范围。该会话负责主工作区的跨入口复核和桌面构建。下文通过数来自上一轮。

用户要下班，已要求本轮收尾并把余项交给下一位 agent。目标是让主聊天、详情、阅读器和所有侧聊共用底层渲染，覆盖 HTML、流式配图、公开思考摘要与查看图片。截图中的窄栏是「章节结构 → AI 识别」。

**先核对工作区。** 本机 main，交接时 HEAD 为 `369a3c25`，代码在未提交的工作树里。没有提交、推送、重启桌面端或发布。多人同时改动，切勿整库还原、整库暂存或直接覆盖同名文件。若换电脑后没有 `runtime/chat-media.mjs`、`src/components/ChatHtmlBlock.tsx` 或 `scripts/test-chat-media-ui.mjs`，先取回原工作树改动。只拉此 HEAD 不包含本次实现。下文路径相对项目根目录，本机验收资料在忽略的 `local-tests/chat-media-01a2ca1d/`。

**换机接手。** [聊天渲染交接包](local-tests/聊天渲染交接-20261231.zip)包含本节、相关源码相对交接基线的差异、文件清单、截图与补测脚本。补丁是 121 个关联路径的工作树快照，包含并行修改，尤其与上面的 DOCX 任务共同涉及 `src/store/streaming.ts`、`scripts/acceptance-plan.mjs`、`scripts/rule-coverage.data.mjs`。其他侧聊和工具栏改动还可能依赖清单外的文件。优先使用已同步的完整工作树。换机时先在副本中 `git apply --check <补丁路径>` 并逐段核对冲突及依赖，不能把两份补丁互相覆盖。原机本地记录和浏览器缓存无需同步到仓库。

### 现有实现和已核实的效果

- [x] 提问由 `QuestionBubble` 进入 `Markdown`，正文由 `AnswerMarkdown` 进入同一组件。主节点、详情、阅读器、普通侧聊、分支讨论、卡片侧聊、画布聊天、章节识别和待办已接入。保留编辑源码、版本、引用、选区和输入区行为。章节标签、待办方案、卡片正文仍使用各自的结构化校验与确认流程。
- [x] `ChatHtmlBlock` + `src/lib/html-material.ts` 预览完整 HTML 页面和 html/htm 围栏。普通预览禁脚本、导航及外部加载，可切回源码。专用可视化和 Office 编辑沿用原通道。
- [x] `runtime/chat-media.mjs`、`src/lib/chat-stream.ts`、`src/lib/answer-assets.ts` 和 `src/store/streaming.ts` 处理事件顺序、独立图片数据及版本。公开摘要中的图和实际工具查看的图分区显示。预览支持鼠标、键盘和 Esc。逐项核对了中止、历史切换、导入、追问、搜索、分享和导出。结构化回答图支持 PNG/JPEG/GIF/WebP，单张编码后 8 MiB，每个读取器总共 32 MiB、64 张。使用临时数据和模拟模型事件，未调用付费模型。
- [x] [首轮逐项记录](local-tests/chat-media-01a2ca1d/checks.tsv) 共 167 项，分批和复测后均通过。首轮 21 个组件与开发、生产预览、工作台、Electron 明暗主题和缩放对照通过。第二轮有并行修改，未完成，不要把首轮当成最新代码一次性全绿。大画布各 21 轮对照，平移 P95 中位数 83.4→83.4 ms，返回输入 390.3→392.9 ms，差异区间跨预算，项目判定 `inconclusive`。详见[验收记录](local-tests/chat-media-01a2ca1d/验收记录.md)。
- 效果可看[用户尺寸的章节侧聊](local-tests/chat-media/chapter-live.png)、[查看原题](local-tests/chat-media/side.png)、[带坐标图和 HTML 的回答](local-tests/chat-media/side-answer.png)、[详情](local-tests/chat-media/detail.png)和[阅读器](local-tests/chat-media/reader.png)。

### 剩余清单（按顺序）

1. [ ] 先看 `AGENTS.md` 和项目架构、设计技能。核对工作树变化及[交接时的 121 个相关路径](local-tests/chat-media-01a2ca1d/scope.json)，该清单用于选测，包含有并行修改的文件。用下面的 `status` 和 `plan` 刷新[第二轮逐项结果](local-tests/chat-media-01a2ca1d/checked-again.tsv)。交接时原批次已停止，最新一轮 99 项通过、67 项待做、1 项失败。两个浏览器组 `series-0` 和 `series-1` 共 36/36 通过，后面 2 至 5 组未启动。续跑应选出 68 项，含下文的 Office 复测。原机日志在 `rerun-all-1.log`、`series-again.log` 和各组同名日志中。
2. [ ] 用 `resume` 继续所有 pending 和 failed，脚本按原计划计算差集，保留旧日志。若项目选测规则更新，先用 `node "$qa/batch-selector.mjs" show` 对照新旧清单。没有本机资料时按文末的项目命令重建验收。首次连续构建因源码变化中断过，后续构建已过。侧聊行字号登记与组件一度不同步，已同步并通过规则检查。目录启动示例曾超时，未改断言再跑已过。
3. [ ] **重点核查 Office 140% 焦点。** 最新一次 `test:office-documents-ui` 在 `scripts/test-office-document-ui.mjs:903` 的真实指针点击后输入框没保持焦点。外层及内层命中均为 true，镜头偏差 0，早先完整通过过。查看 `office-canvas-focus.json`、`office-canvas-hits.json`、`series-again.log` 与 `together-office.log`。分别在 Edge 和隔离 Chromium 单独复测，保留日志。若稳定重现，追查焦点路径，勿放宽断言。PDF/Office 选中线是另一项，已按 0.75 屏幕像素和真实边缘对照修好测试，粗线和遮挡负例均已核验。
4. [ ] 补跑本机 `check-live-reasoning.mjs`。它在正式图文测试外增加了思考图放大、Esc、正文出现后展开原图、同条消息连续 PNG/JPEG/GIF/WebP 各自解码和键盘放大。目前仅语法检查通过。检查 `live-view/reasoning-live.png` 与 `reasoning-and-reply.png`，必要时看失败截图。额外容量测试已通过，见 `limits.log`。不要在报告中提前声称四格式实测通过。
5. [ ] 并行变更集中在 `SideChatSlot.tsx`、`typography-canvas.json`、`test-side-chat-ui.mjs`，另有 Office、工具栏、流式处理等改动。最新代码上再跑下方聊天及项目检查，核对图文、执行记录、分支切换、排队、追问、保存和恢复。未解决的失败按具体日志定位。不得读取真实用户材料、凭证或改动私人数据。
6. [ ] 隔离构建后再做跨入口验收。最后用日常默认配置运行 `npm run desktop:prepare` 并再次确认 `Desktop build already up to date`。并行改动触发 `Source changed during the build` 时待源码稳定后重跑，不绕过指纹。不要替用户关闭应用。按实际结果更新验收记录、核验链接、检查相关文件差异，回报仍然不确定的性能结果。不主动提交或发布。

### 本机可直接接着跑

在项目根目录按 AGENTS.md 用 Git Bash。先只查看状态。原进程完成本组后 `series-1-result.log` 会出现，若中断则核对进程和日志是否还在更新。

```bash
qa=local-tests/chat-media-01a2ca1d
bash "$qa/resume.sh" status
bash "$qa/resume.sh" plan
node "$qa/scope-state.mjs" resumed handoff
# After the original batch stops
bash "$qa/resume.sh" resume
```

补测用独立数据，各项串行执行，记录各自退出码。下面第一个子进程外不要保留隔离用的环境变量。

```bash
qa=local-tests/chat-media-01a2ca1d
(
  export THOUGHTDAG_HOME="$(pwd -W)/$qa/post-home" THOUGHTDAG_DISK_STORAGE=0 STORYBOOK_DISABLE_TELEMETRY=1
  export CHROME_PATH='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  chrome="$(pwd -W)/$qa/browsers/chromium-1228/chrome-win64/chrome.exe"
  OFFICE_UI_OUTPUT="$(pwd -W)/$qa/after-office-edge.json" npm run test:office-documents-ui
  CHROME_PATH="$chrome" OFFICE_UI_OUTPUT="$(pwd -W)/$qa/after-office-chrome.json" npm run test:office-documents-ui
  CHROME_PATH="$chrome" node "$qa/check-live-reasoning.mjs"
  CHROME_PATH="$chrome" node "$qa/validate-browser.mjs" test-chat-media-ui.mjs test-response-actions-ui.mjs test-agent-activity-ui.mjs test-activity-images-ui.mjs
  for name in side-chat side-cards agent-activity background answer-stream-ui explicit-context acceptance rules; do npm run "test:$name" || break; done
  node scripts/test-reference-context.mjs
  npm run rules:check && node node_modules/typescript/bin/tsc -b && npm run storybook:check && npm run lint
  npm run desktop:prepare && node "$qa/entry-qa.mjs"
)
npm run desktop:prepare && npm run desktop:prepare
```

若在另一台机器只有源码和本留言，先确认完整工作树，按当地路径设置临时 `THOUGHTDAG_HOME`、`THOUGHTDAG_DISK_STORAGE=0` 和 `CHROME_PATH`。从 `node scripts/test-chat-media-ui.mjs`、`npm run test:side-chat`、`npm run test:structure`、`npm run test:todo-ui`、`npm run test:side-cards`、`node scripts/test-canvas-chat-stream-ui.mjs` 入手，再按 `CONTRIBUTING_ZH.md` 运行 `npm run check:changed` 和跨入口验收。若本机资料缺失，不能只凭留言声称复核已过。

</details>
