# 创建、发送和继续对话

以下每行是独立的 `canvas_call` 输入。编号仅作演示。后续步骤使用回执里的真实编号和标识。带 `planId` 的操作都要在核对预览后单独调用 `canvas_apply`。不要把后面的操作排在尚未确认的预览后自动执行。

## 1. 选执行方式

```jsonl
{"action":"canvas_models","args":{"kind":"chat"}}
{"action":"canvas_models","args":{"kind":"agent"}}
{"action":"canvas_inspect","args":{"target":6}}
```

- `chat` 是文字对话，`agent` 是能用工具的 Agent。需要特定来源时才用兼容筛选 `api`、`codex-chat`、`codex`。模型列表与画布模型选择器共用数据。若找不到，检查 `nextOffset` 分页，或报告缺少的连接，切勿改用其他模型顶替。
- `options[]` 有精确 `id`、`runtime`、`kind`、支持的 `efforts`、`defaultEffort`、`supportsFast`、`defaultFast` 和 `vision`。用 `model` 传完整 `id`。不传时新建独立节点用 `defaultModel`。不要把显示名称或某个模型的思考档位套在别的模型上。
- `effort` 须来自该条目的 `efforts`，空数组表示不能自选。`effort:""` 恢复默认值。仅支持快速模式的模型可以传 `fast:true` 或 `fast:false`。同模型下只改一项会保留其他显式配置。切换模型后重新核对可用档位与最终生效值。旧回答的模型归属以其版本记录为准。
- `canvas_inspect` 的 `execution` 是节点的当前配置，`blocker` 可说明为什么暂不可改。连线、材料和位置另查 `canvas_relations`、`canvas_preview_context` 和 `canvas_geometry`。

## 2. 创建独立节点，或改已存在的草稿

```jsonl
{"action":"canvas_create_draft","args":{"kind":"chat","anchorNumber":6,"side":"right","gap":96,"displayName":"核对范围","question":"请列出需要验证的三项假设。"}}
{"action":"canvas_create_draft","args":{"kind":"agent","model":"<agent-id>","effort":"high","fast":false,"x":1180,"y":480,"displayName":"验证","question":"检查给定材料并列出证据。"}}
{"action":"canvas_update","args":{"nodeNumber":7,"field":"draft","text":"按风险从高到低列三条，分别说明依据。"}}
{"action":"canvas_model","args":{"nodeNumber":8,"effort":"high"}}
{"action":"canvas_apply","args":{"planId":"<preview-id>"}}
```

- `canvas_create_draft` 立即创建，省略 `question` 即为空草稿。若已有用户指定节点，优先改该节点，避免另建同名副本。`canvas_update` 可改 `displayName`、未发送的 `draft` 或当前版本的 `answer`，覆盖回答须明确获准。`canvas_model` 可改 `kind`、`model`、`effort` 和 `fast`，不会发问或重跑。
- 相对位置以 `anchorNumber` 为准，默认用本轮在主画布上的节点。`side` 可取 `left/right/top/bottom`，`gap` 为画布单位。绝对定位用 `x,y`，与 `side,gap` 互斥。不要因为位置相邻就继承上下文。只有明确要求从锚点分支才传 `inherit:true`。创建后检查 `nodeNumber`、`visible`、`kind`、`model`、`effort`、`fast` 和 `sent`。
- 相互独立的两位参与者建两个独立节点。若需要第二个只参考第一份答案，用 `canvas_edges` 加 `reference`。需要完整对话链用 `continue`。单纯画线用 `association`。把用户要的输入通过指定连线或明确提及交给节点，查看实际上下文后再发。工具权限和父 Agent 的其他历史不会因相邻而转交。

## 3. 发送、等待并读回

```jsonl
{"action":"canvas_preview_context","args":{"nodeNumber":7}}
{"action":"canvas_generate","args":{"nodeNumber":7,"mode":"send"}}
{"action":"canvas_apply","args":{"planId":"<send-plan>"}}
{"action":"canvas_wait","args":{"runId":"<run-id>","timeoutMs":20000}}
{"action":"canvas_status","args":{"nodeNumber":7}}
{"action":"canvas_result","args":{"runId":"<run-id>","nodeNumber":7,"offset":0,"limit":3000}}
```

- `send` 用非空草稿。`ask` 必须带 `question`，会在指定节点改题并提问。`replay` 原位追加回答版本。`regenerate` 新建同级节点，检查返回的 `created`。`stop` 请求停止当前生成，可能暂停相关队列。运行可能计费、访问网络或执行工具，必须核对问题、模型、上游和审批。
- `requested` 只说明已发起。记录 `runId` 与 `rows[].nodeNumber`。`canvas_status` 立即读状态，`canvas_wait` 最长等 20 秒，两者传 `runId` 或 `nodeNumber` 之一。`timedOut` 后按同一个标识继续等。`pending` 还在排队，`running` 正运行。`awaiting_approval` 时告知用户哪一项需处理，不替用户确认。不要等待自己或为等待而重复发问。
- `settled` 表示没有待发送和运行项。逐项核对 `completed`、`answeredBy`、`effort`、`version`。`failed/interrupted/skipped/changed` 分别检查失败、中断、上游依赖与版本变化。`completion_not_verified` 表示未能核实本轮完整结束，即使已有可见文字也先停下核查。`canvas_result` 只读本轮提交且完成后未再变化的答案。根据 `nextOffset` 接着读。旧回答通过 `canvas_access` 授权后用 `canvas_text`。
- 禁止把上一轮的 `runId` 或 `planId` 交给下一轮复用。若中断后恢复，先按节点号查状态和版本。旧任务正在生成时避免重发。

## 4. 续聊，保留原问答

```jsonl
{"action":"canvas_continue","args":{"nodeNumber":7,"question":"哪条证据最弱，为什么？","side":"bottom","gap":80}}
{"action":"canvas_continue","args":{"nodeNumber":8,"kind":"chat","model":"<chat-id>","question":"把上轮结果改写成三句话。"}}
{"action":"canvas_generate","args":{"nodeNumber":9,"mode":"send"}}
{"action":"canvas_apply","args":{"planId":"<follow-up-send-plan>"}}
```

从已完成的节点出发。`canvas_continue` 立即在主画布新建草稿并添加父到子的继承线，默认位于下方，沿用原配置，可显式切换 Chat 与 Agent。追问用新编号，不修改原问题。检查继承关系后按第 3 步发送、等候和回读。若用户要比较多次回答，按要求从同一父节点建不同分支。

## 5. 一次搭好多步任务

```jsonl
{"action":"canvas_build","args":{"anchorNumber":6,"nodes":[{"key":"a","kind":"chat","text":"列出支持理由。","x":400,"y":60},{"key":"b","kind":"agent","model":"<agent-id>","effort":"high","text":"核查反例。","x":1100,"y":60},{"key":"c","kind":"chat","text":"对照两方观点，标明未知项。","x":740,"y":1040}],"edges":[{"from":6,"to":"a","relation":"reference"},{"from":6,"to":"b","relation":"reference"},{"from":"a","to":"c","relation":"reference"},{"from":"b","to":"c","relation":"reference"}]}}
{"action":"canvas_apply","args":{"planId":"<build-plan>"}}
{"action":"canvas_dispatch","args":{"nodeNumbers":[7,8,9],"concurrency":2}}
{"action":"canvas_apply","args":{"planId":"<dispatch-plan>"}}
{"action":"canvas_wait","args":{"runId":"<group-run>"}}
{"action":"canvas_cancel","args":{"runId":"<group-run>"}}
```

- 仅在需要时执行最后一行的取消预览。每批最多 20 个新节点和 50 条线。`key` 用小写字母开头，后接小写字母、数字或下划线，最长 24 位。`from` 可为已有节点编号或本批键，`to` 用本批键。`canvas_build` 只建图，读取 `created` 中的 `key → nodeNumber` 映射。已有节点之间另用 `canvas_edges`。
- `canvas_dispatch` 接受 1 至 20 个非空未发送草稿，并发度 1 至 4，默认 1，预览 `steps` 的输入和 `dependsOn`。一个计划审核整批。继承、引用以及问题中的节点提及决定依赖。仅关联的线不传上下文。循环依赖须先调整。上游失败或内容变更时核对跳过项，禁止自动重发。
- 保持原画布和本轮开启，直到全部结束。审批后等待依赖完成再调度。用户要求停止整批时用 `canvas_cancel` 加 `canvas_apply`，核查已发送项和待发项。外部执行和已消耗额度无法靠画布撤销恢复。

## 6. 单节点队列、合并与代码执行

分别按需使用。管理队列前查状态，编辑前先暂停。队列序号从 1 开始，`kind:guide` 是引导词。合并总结会调用模型，`weave` 需要高亮。只在用户明确要求运行代码，且核对过 #14 的代码内容和影响后才启动它。每个动作都要看自身回执，不假定都返回 `runId`。

```jsonl
{"action":"canvas_queue","args":{"nodeNumber":7,"mode":"status"}}
{"action":"canvas_queue","args":{"nodeNumber":7,"mode":"add","kind":"queue","text":"只列出仍需验证的两处差异。"}}
{"action":"canvas_combine","args":{"nodeNumbers":[7,8],"mode":"merge","intent":"汇总双方一致的结论，保留争议。"}}
{"action":"canvas_execute","args":{"nodeNumber":14,"mode":"start"}}
```
