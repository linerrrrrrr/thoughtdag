<div align="center">

<img src="public/favicon.svg" width="72" alt="ThoughtDAG logo"/>

# ThoughtDAG

ThoughtDAG 是开源 AI 对话画布。每轮问答是一个节点。连接不同分支，选择下一问要用的上下文。

打开[在线演示](https://app.thoughtdag.workers.dev)，点击**载入示例画布**，无需 API 密钥。

[下载](https://chenxiachan.github.io/thoughtdag/zh.html#download) · [开始使用](#开始使用) · [官网](https://chenxiachan.github.io/thoughtdag/zh.html) · [研究](https://chenxiachan.github.io/thoughtdag/research/zh/) · [文档](https://chenxiachan.github.io/thoughtdag/docs/zh/) · [English](./README.md)

![License](https://img.shields.io/badge/许可-MIT-green)

<a href="https://trendshift.io/repositories/89640?utm_source=trendshift-badge&utm_medium=badge&utm_campaign=badge-trendshift-89640" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/89640/daily?language=TypeScript" alt="chenxiachan/thoughtdag | Trendshift" width="250" height="55"/></a>

</div>

<img src="docs/hero-demo-zh.gif" width="100%" alt="ThoughtDAG 的使用过程：从文档里提问，展开对话分支，编辑承载上下文的连线。"/>

<p align="center"><a href="https://www.youtube.com/watch?v=-8BqAyaoNXQ">观看 33 秒介绍</a></p>

## 开始使用

| 使用方式 | 操作 |
|---|---|
| 桌面版 | [下载 macOS、Windows x64 或 Linux x64 版](https://chenxiachan.github.io/thoughtdag/zh.html#download)。在装有 Homebrew 的 Mac 上，也可运行 `brew install --cask thoughtdag`。 |
| 源码桌面版 | Windows 双击 `ThoughtDAG.cmd`，各平台可运行 `npm run desktop`。拉取更新后运行 `npm run desktop:prepare`，再重新启动。详见[启动说明](CONTRIBUTING_ZH.md#源码桌面版启动) |
| [从源码运行网页版](CONTRIBUTING_ZH.md#开发环境) | 推荐使用 Node.js 24 和 npm。在仓库根目录运行 `npm install`，再运行 `npm run dev:vite-server`。打开 Vite 输出的 **Local** 地址。 |
| DeepSeek Harness 网页插件 | [核对安装条件](https://chenxiachan.github.io/thoughtdag/docs/zh/guides/deepseek-harness)。运行 `dsh plugin --profile web add dsh-thoughtdag`，再运行 `dsh web`。 |
| [CLI 与只读 MCP](cli/README.md) | 使用 Node.js 20 或更高版本，在项目目录运行 `npx thoughtdag why src/lib/api.ts`。替换示例路径即可查询哪些本机 Agent 会话读写过你的文件。 |

桌面版和源码版可直接在应用内[连接模型](docs/setup_ZH.md)来生成回答，无需配置 `.env`。

## 它能做什么

<a id="唯一法则"></a>

- **调整上下文**。对话节点间的连线可续接上文、只引用一轮问答，或仅标记关联而不传递内容。发送前可核对来源，调整多路对话的顺序。断开连线可排除这条路径并保留节点。重新生成即可比较前后回答。
- **摘录图文**。把段落或图片保存为节点。摘录 PDF 时，点击节点上的页码可返回原文。
- **导入会话**。在画布切换器中选择**导入备份**，可将 Claude Code、Codex、DeepSeek Harness 或 Pi 的未压缩 `.jsonl` 会话文件展开为图。
- **回忆历史讨论**。桌面版和 Harness 插件可通过本机索引把相关片段加入提问，也可用 Jev 为片段排序。在线演示无法访问本机索引。

[上下文操作说明](https://chenxiachan.github.io/thoughtdag/docs/zh/guides/context-control) · [完整功能索引](docs/features_ZH.md)

## 模型、成本与隐私

画布、文档和历史索引默认保存在本机。可在本机运行 Ollama，或接入兼容 OpenAI 的端点。

远程模型服务商会收到请求内容，可能收费。若用远程模型为回忆片段排序，它会收到问题和候选片段。即使对话模型在本机运行，远程工具也会收到相应查询。[隐私与存储](docs/zh/reference/privacy-storage.md)

### 编辑办公文档

画布节点、阅读器和附件详情都用 ONLYOFFICE 编辑 DOCX、XLSX 和 PPTX。保存时写回画布中的文件。外部导入的文件只更新工作副本。

- Windows x64 安装包自带本地内核。从源码使用本地内核时，在装好依赖后、首次启动前运行一次 `npm run office:stage:native`。
- 其他平台需接入[可信的文档服务](deploy/onlyoffice/README.md)才能编辑。Windows x64 也可在文档设置中切换到此模式。服务会收到所编辑文件的副本。

纯静态网页不提供编辑服务。服务不可用时，可重试、只读预览或导出。[验收记录](docs/reference/office-suite-validation.md)

## 研究

[查看公开的方法、数据和脚本](https://chenxiachan.github.io/thoughtdag/research/zh/)

| 研究 | 结果 |
|---|---|
| **Agent 一轮的 token 去了哪里** · 2026 年 10 月<br/>[报告](https://chenxiachan.github.io/thoughtdag/research/agent-turn-tokens/zh/) · [English](https://chenxiachan.github.io/thoughtdag/research/agent-turn-tokens/) | 作者将 3,237 轮日志按四种 Agent 运行环境分组。各组最终回答占该组 token 总量的比例约为 **1% 到 7%**。Claude Code 和 DeepSeek Harness 通常会把思考内容带入下一轮。 |
| **大模型的上下文修复** · 试点 v2，2026 年 8 月<br/>[报告](https://chenxiachan.github.io/thoughtdag/research/context-repair-pilot-v2/zh/) · [English](https://chenxiachan.github.io/thoughtdag/research/context-repair-pilot-v2/) · [案例](https://chenxiachan.github.io/thoughtdag/stories/context-repair/?lang=zh) | 18 个案例在 9 个模型端点上产生了 162 个偏离预期的结果。只删错误源头修复了 **152 个**，删除整个受污染子图修复了 **162 个**。 |
| **TraceVista** · 合作<br/>[在线演示](https://tracevista.pages.dev/) · [GitHub](https://github.com/Superone77/TraceVista) | TraceVista 用 ThoughtDAG 的缩放摘要展示 Agent 工作流程。可逐步展开到单个动作，沿回答链接查看原始记录。 |

## 贡献者

<a href="https://github.com/KehanLiu" title="@KehanLiu"><img src="https://github.com/KehanLiu.png?size=80" width="40" height="40" alt="@KehanLiu" /></a>
<a href="https://github.com/nasodaengineer" title="@nasodaengineer"><img src="https://github.com/nasodaengineer.png?size=80" width="40" height="40" alt="@nasodaengineer" /></a>
<a href="https://github.com/hexu321" title="@hexu321"><img src="https://github.com/hexu321.png?size=80" width="40" height="40" alt="@hexu321" /></a>
<a href="https://github.com/Moya-Doc" title="@Moya-Doc"><img src="https://github.com/Moya-Doc.png?size=80" width="40" height="40" alt="@Moya-Doc" /></a>
<a href="https://github.com/nanami-0713" title="@nanami-0713"><img src="https://github.com/nanami-0713.png?size=80" width="40" height="40" alt="@nanami-0713" /></a>
<a href="https://github.com/LHN-xiao-hai-tun" title="@LHN-xiao-hai-tun"><img src="https://github.com/LHN-xiao-hai-tun.png?size=80" width="40" height="40" alt="@LHN-xiao-hai-tun" /></a>
<a href="https://github.com/HarveyZed" title="@HarveyZed"><img src="https://github.com/HarveyZed.png?size=80" width="40" height="40" alt="@HarveyZed" /></a>
<a href="https://github.com/Pireirik" title="@Pireirik"><img src="https://github.com/Pireirik.png?size=80" width="40" height="40" alt="@Pireirik" /></a>
<a href="https://github.com/suhyungJang" title="@suhyungJang"><img src="https://github.com/suhyungJang.png?size=80" width="40" height="40" alt="@suhyungJang" /></a>
<a href="https://github.com/MrUncleXiang" title="@MrUncleXiang"><img src="https://github.com/MrUncleXiang.png?size=80" width="40" height="40" alt="@MrUncleXiang" /></a>
<a href="https://github.com/Heizaillica469" title="@Heizaillica469"><img src="https://github.com/Heizaillica469.png?size=80" width="40" height="40" alt="@Heizaillica469" /></a>
<a href="https://github.com/orphiczhou" title="@orphiczhou"><img src="https://github.com/orphiczhou.png?size=80" width="40" height="40" alt="@orphiczhou" /></a>
<a href="https://github.com/Archiloss" title="@Archiloss"><img src="https://github.com/Archiloss.png?size=80" width="40" height="40" alt="@Archiloss" /></a>

欢迎参与贡献，从 [CONTRIBUTING_ZH.md](./CONTRIBUTING_ZH.md) 开始。

## 支持者

感谢首位支持者 **@andreilaiter** 和所有支持 ThoughtDAG 的人。

<a href="https://buymeacoffee.com/chatchan92"><img src="docs/supporters/support-thoughtdag.svg" alt="支持 ThoughtDAG" width="252" /></a>

## 引用

```bibtex
@software{chen_thoughtdag_2026,
  author  = {Chen, Xia},
  title   = {ThoughtDAG: an instrument for legible human-AI collaboration},
  year    = {2026},
  url     = {https://github.com/chenxiachan/thoughtdag},
  license = {MIT}
}
```

---

<div align="center">

[MIT](./LICENSE) © 2026 Xia Chen · [功能状态](docs/zh/reference/feature-status.md) · [反馈](https://github.com/chenxiachan/thoughtdag/issues)

</div>
