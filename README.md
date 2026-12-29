<div align="center">

<img src="public/favicon.svg" width="72" alt="ThoughtDAG logo"/>

# ThoughtDAG

ThoughtDAG is an open-source AI chat canvas. Each exchange is a node. Connect branches to choose what the model sees next.

In the [browser demo](https://app.thoughtdag.workers.dev), select **Load example canvas**. No API key required.

[Download](https://chenxiachan.github.io/thoughtdag/#download) · [Get started](#get-started) · [Website](https://chenxiachan.github.io/thoughtdag/) · [Research](https://chenxiachan.github.io/thoughtdag/research/) · [Docs](https://chenxiachan.github.io/thoughtdag/docs/) · [中文](./README_ZH.md)

![License](https://img.shields.io/badge/license-MIT-green)

<a href="https://trendshift.io/repositories/89640?utm_source=trendshift-badge&utm_medium=badge&utm_campaign=badge-trendshift-89640" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/89640/daily?language=TypeScript" alt="chenxiachan/thoughtdag | Trendshift" width="250" height="55"/></a>

</div>

<img src="docs/hero-demo-en.gif" width="100%" alt="ThoughtDAG in use: ask from a document, branch a conversation, and edit the connections that carry context."/>

<p align="center"><a href="https://www.youtube.com/watch?v=-8BqAyaoNXQ">Watch the 33-second tour</a></p>

## Get started

| Option | How to start |
|---|---|
| Desktop app | [Download for macOS, Windows x64, or Linux x64](https://chenxiachan.github.io/thoughtdag/#download). On macOS with Homebrew, you can also run `brew install --cask thoughtdag`. |
| Desktop from source | Double-click `ThoughtDAG.cmd` on Windows or run `npm run desktop` on any platform. After pulling updates, run `npm run desktop:prepare` and restart. [Startup guide](CONTRIBUTING.md#desktop-from-source) |
| [Web from source](CONTRIBUTING.md#development-setup) | We recommend Node.js 24 with npm. In the repository root, run `npm install`, then `npm run dev:vite-server`. Open Vite's **Local** URL. |
| DeepSeek Harness web plugin | [Check the prerequisites](https://chenxiachan.github.io/thoughtdag/docs/guides/deepseek-harness). Run `dsh plugin --profile web add dsh-thoughtdag`, then `dsh web`. |
| [CLI and read-only MCP](cli/README.md) | With Node.js 20 or later, run `npx thoughtdag why src/lib/api.ts` in your project. Replace the path to find local agent sessions that touched your file. |

To generate answers on desktop or from source, [connect a model](docs/setup.md) in the app. You don't need an `.env` file.

## What it does

<a id="the-one-rule"></a>

- **Edit context.** A wire between chats can pass the conversation, quote one exchange, or link nodes without sharing content. Check sources and reorder incoming threads before sending. Disconnect a wire to exclude that path without deleting nodes. Regenerate to compare answers.
- **Clip text and images.** Save a passage or image as a node. For PDF clips, click the page number to return to the source.
- **Import sessions.** In the canvas switcher, choose **Import backup**. Load a plain `.jsonl` session from Claude Code, Codex, DeepSeek Harness, or Pi as a graph.
- **Recall earlier work.** The desktop app and Harness plugin can add excerpts from the local index to a question. Jev can rank them. The browser demo has no access to that index.

[Context guide](https://chenxiachan.github.io/thoughtdag/docs/guides/context-control) · [Feature index](docs/features.md)

## Models, cost and privacy

ThoughtDAG stores canvases, documents, and the history index locally by default. You can run Ollama locally or use an OpenAI-compatible endpoint.

Remote model providers receive request content and may charge you. If you use a remote model to rank excerpts, it receives the question and candidates. Remote tools receive queries even when your chat model runs locally. [Privacy and storage](docs/reference/privacy-storage.md)

### Edit office files

ThoughtDAG uses ONLYOFFICE to edit DOCX, XLSX, and PPTX in nodes, the reader, and attachment details. Saving updates the file on the canvas. For external imports, that's a working copy.

- Windows x64 builds include the local runtime. For local editing from source, run `npm run office:stage:native` once between dependency installation and startup.
- For editing on other platforms, [connect a trusted document service](deploy/onlyoffice/README.md). You can also select this mode on Windows x64 in document settings. The service receives a copy of each file you edit.

Static hosting alone provides no editor service. If the service fails, retry, preview the file, or export it. [Validation record](docs/reference/office-suite-validation.md)

## Research

[Browse the public methods, data, and scripts](https://chenxiachan.github.io/thoughtdag/research/)

| Study | Result |
|---|---|
| **Where an Agent Turn's Tokens Go** · Oct 2026<br/>[Report](https://chenxiachan.github.io/thoughtdag/research/agent-turn-tokens/) · [中文](https://chenxiachan.github.io/thoughtdag/research/agent-turn-tokens/zh/) | The author grouped 3,237 logged turns by runtime. Final answers accounted for **about 1% to 7%** of each group's tokens. Claude Code and DeepSeek Harness usually kept reasoning in the next turn's context. |
| **Context Repair for LLMs** · pilot v2, Aug 2026<br/>[Report](https://chenxiachan.github.io/thoughtdag/research/context-repair-pilot-v2/) · [中文](https://chenxiachan.github.io/thoughtdag/research/context-repair-pilot-v2/zh/) · [case study](https://chenxiachan.github.io/thoughtdag/stories/context-repair/) | Across 18 cases and 9 model endpoints, deleting the error source alone fixed **152 of 162** derailed outcomes. Removing the affected subgraph fixed **all 162**. |
| **TraceVista** · collaboration<br/>[Demo](https://tracevista.pages.dev/) · [GitHub](https://github.com/Superone77/TraceVista) | TraceVista uses ThoughtDAG's zoom summaries to map agent workflows. Expand the map to inspect each action or follow an answer to its source record. |

## Contributors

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

Contributions are welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md).

## Supporters

Thank you to **@andreilaiter**, our first supporter, and everyone who supports ThoughtDAG.

<a href="https://buymeacoffee.com/chatchan92"><img src="docs/supporters/support-thoughtdag.svg" alt="Support ThoughtDAG" width="252" /></a>

## Cite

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

[MIT](./LICENSE) © 2026 Xia Chen · [Feature status](docs/reference/feature-status.md) · [Feedback](https://github.com/chenxiachan/thoughtdag/issues)

</div>
