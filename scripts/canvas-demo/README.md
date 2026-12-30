# 完整画布演示

方案对比默认采用[轻量视觉探索模式](../../.agents/skills/thoughtdag-canvas-demo/SKILL.md)，优先复用已有预览，先交付可查看的效果。

可直接让 AI 用 [`$thoughtdag-canvas-demo`](../../.agents/skills/thoughtdag-canvas-demo/SKILL.md) 演示，也可在项目根目录运行以下命令。成功时只输出一个地址。两种模式都挂载产品 `App`，可以平移、缩放、连线和编辑节点。切换方案只替换样式，刷新还原样例。

```sh
npm run -s demo -- --live
npm run -s demo -- changes.css --live
npm run -s demo -- options.json --live
npm run -s demo -- scripts/canvas-demo/ruler.json --live
npm run -s demo -- chapters --live
npm run -s demo -- wetlands --live
npm run -s demo -- shadows
npm run -s demo -- options.json --start 文档组
npm run -s demo -- shadows --canvas 观察.thoughtdag.json --out 预览.html
```

- **非数字章节** 用 `chapters --live` 在内存中生成两本演示 PDF。需要本机 Chromium、Edge 或 Chrome，也可以用 `CHROME_PATH` 指定浏览器。默认打开 B「章内展开」。在地址末尾加 `#compare` 并排查看数字标尺和三种方案，加 `#compare/essays` 查看无编号随笔。单独查看时用 `#0`、`#A`、`#B`、`#C`，第二本书加 `/essays`。点同页刻度选引用范围，拖到画布空白处试连线。AI 建议和短标题是演示预设，标题位置与目录匹配结果来自样书，预览不读取已保存画布。
- **默认画布** 在普通画布里编排节点和连线，打开「设置 → 概览画布」，从本机画布复制或上传画布文件，把要展示的画布拖到清单首位。无参数、CSS、阴影和未指定 `scene` 的 JSON 方案都使用首项副本。已有起始视角时沿用该视角，否则自动显示全图。指定 `--start` 可以改为从某一组节点开始。
- **清单与旧编排** 首次创建清单前，演示仍读取旧版保存的编排。清单建立后按清单顺序读取，清空清单不会重新启用旧记录。项目可选配 `src/assets/overview.default.json`，文件使用应用导出的内置示例格式。首次加载时已有本机编排优先，移除内置项后不会自动补回。没有可用编排和内置文件时，命令行沿用观鸟演示，不向清单添加条目。
- **阅读渐变** [标尺配色方案](./ruler.json) 跟随概览画布首项，默认在浅色主题下定位到「研究说明」。浅色为 A 晴蓝、B 青瓷、D 青灰，暗色为 A 冰蓝、C 雾紫、D 雾银。两组都直接使用应用的单轨渐变，分别记住当前窗口选中的方案。点「网页快照」可观察密集刻度。方案文件的 `lighting` 指定初始主题，`ruler` 选择标尺方案，`swatch` 给方案字母着色。设置只影响演示窗口。
- **文档定位** 同格式有多份分页文档时，按节点顺序分别定位，例如 `--start "DOCX 2"`。有 HTML 文件或网页快照时，可用 `--start HTML` 或 `--start 网页快照` 定位到对应的一组节点。分页预览按原文件内容匹配，各预览窗口分别加载自己的文档。演示不会调用在线文档服务。
- **实时预览** 加 `--live`。本机 Vite 服务加载当前源码。更换清单首项或更新首项内容后，已打开的实时演示会自动刷新，正在回放时延后刷新。演示窗口中的临时编辑只在当前窗口生效。按 Ctrl+C 停止服务。
- **正式入口** 在主应用地址后加 `#settings/demo-canvas` 打开概览画布清单，旧链接 `#demo-canvas/edit` 也进入这份清单。清单中的画布可只读浏览、缩放和平移。用 `#settings/visual` 打开视觉方案，`#settings/nodes` 打开节点显示，`#settings/nodes/ruler` 进入节点显示的画布预览。悬浮卡片的「参数调节」用于试调、还原与应用。「画布与回放」用于定位和回放。
- **直接比较标尺** 用 `#settings/nodes/ruler/single-gradient` 或 `#settings/nodes/ruler/marginalia` 试用单轨渐变或章节旁注，并优先定位到带章的节点。普通标尺入口沿用保存的视角。切换预设不重置镜头，退出不保存试调。
- **离线快照** 省略 `--live`。默认输出到 `local-tests/canvas-demos/`，双击即可打开。已导出的文件保留生成时的版本，含当时已保存的编排和回答。分享前检查内容，公开示例可显式使用 `--scene wetlands`。
- **本机历史回放** 仅在用户明确指定时运行 `npm run -s demo -- --live --replay`。启动时只读项目本机数据库，取最多 48 条已完成的问答及简短活动标题，在随机的本机地址打开「视觉方案」浮卡。地址和窗口含私人内容，请勿分享。该模式无法导出 HTML。项目内也可从「设置 → 视觉方案」进入，在浮卡中选择来源画布。
- **模拟生成** 命令行、客户端和 API 都在演示窗口内使用历史原文分段输出，等待时间和活动进度按演示节奏模拟。手动提问同样使用所选回答。没有历史时，应用内提供内置样例。切换样式保留视角和操作，点击「应用方案」只保存两项阴影设置。命令行演示的设置仅在窗口内生效。
- **存储范围** 使用源码项目的本机数据目录，遵循 `THOUGHTDAG_HOME` 和 `THOUGHTDAG_DISK_STORAGE`。默认只读取清单及首项对应的编排，不扫描项目会话，也不回写清单和原画布。纯浏览器 IndexedDB 与其他独立数据目录不会跨环境同步。
- **指定样例** `wetlands` 有四类文档和相连的问答、笔记、代码等节点。`gallery` 使用工作台的部分操作样例，材料来自项目公开的 [Agent 单轮 token 报告](../../website/research/agent-turn-tokens/zh/index.html)和[上下文修复试点](../../website/research/context-repair-pilot-v2/zh/index.html)。HTML 文件和网页快照内嵌样式和插图，另有两张原图、JSON 统计数据和基准测试的 Markdown 说明。启动时只读仓库文件，不采集本机会话。显式指定场景或 `--canvas` 时使用该输入，保留已保存的编排。
- AI 比较一个改动只需写 CSS 文件。比较多款时写下面的 JSON。`initial` 从 0 开始，`views` 用节点 ID 指定取景范围。
- 阴影预设见 [shadows.json](./shadows.json)。`"shadow":"auto"` 读取产品 CSS，手动拖动滑杆才覆盖样式，「恢复本档」恢复跟随。数值数组依次为下移、模糊半径、浅色不透明度、深色不透明度，前两项用 px，后两项用百分数。「复制方案」会复制一项 JSON。

```json
{
  "title": "节点边框",
  "initial": 1,
  "variants": [
    { "name": "当前" },
    { "name": "加深", "css": ".thought-node{border-color:var(--color-line-strong)}" }
  ],
  "views": { "文档对照": ["pdf", "docx"] }
}
```

两种模式共用产品渲染插件和演示入口，数据只放在演示页内存中，模型和在线编辑服务未连接。命令行与应用内的观鸟样例共用 `src/assets/canvas-example/` 中的预览页。修改样例文稿后，可运行 `node scripts/canvas-demo/documents.mjs` 重新生成预览页。使用 `--canvas` 时，指定的节点、连线和节点附件会嵌入页面，分享前请核对内容。
