# Complete feature index

[中文](/zh/features) · [Guide map](/guides/)

This is a scan of current product areas. The feature guides explain how to use them; [Feature status](/reference/feature-status) separates current behavior from experimental directions.

## Canvas and navigation

- Multiple canvases with create, rename, switch, archive, and delete flows.
- Infinite canvas: the wheel or a pinch zooms, middle/right-drag pans, nodes move, a drag box selects. On a trackpad, ⋯ → Wheel pans the canvas makes a two-finger scroll pan instead (zoom by pinch or ⌘/Ctrl + wheel).
- Cards can follow the canvas zoom or stay at Full, Summary or Compact detail.
- Minimap, zoom controls, frame navigator, node search, structural arrow-key navigation, and root-path highlighting.
- **Tidy layout**, local **Align**, frames, annotations, undo, and redo.

Guide: [Canvas, navigation, and frames](/guides/canvas-projects)

## Conversation nodes and details {#conversation-nodes-and-floating-panel}

- One node stores a question, answer versions, model provenance, highlights, and attachments.
- Continue a path, edit questions and answers, or regenerate in place or as a sibling node.
- Node details have Conversation and Materials tabs. On the canvas, select a node to copy its number or inspect multiple context sources from its top-left label.
- Right-click node menu for panel/reading access, regeneration, summarizing to a Markdown node, copying, CLI continuation, duplication, archiving, and deletion.

Guide: [Conversation nodes and panel](/guides/conversations)

## Wires and model-visible context

- Continue conversations along solid paths, quote individual turns through dashed references, or mark a visual relationship with a dotted, arrowless association.
- The canvas node’s **Context · N sources** entry inspects multiple inputs and orders incoming conversation blocks.
- Delete or convert a wire without deleting its nodes; archive content to exclude it while retaining it.
- Context fingerprints flag stale answers. Each flagged node can be regenerated individually.
- Controlled comparison by regenerating the same question and model after a context change.

Guide: [Control context](/guides/context-control) · [Versions, staleness, and replay](/guides/versions-replay)

## Material nodes and reader

- PDF, image, HTML, DOCX, Markdown, text, code, and link-snapshot materials within current [input boundaries](/reference/supported-inputs).
- Original/text/digest views where available; document recognition and editable extracted text.
- Clip a passage or image into its own node and keep a link to the source page.
- Reading rail for source-grounded question chains, with jumps between source, answer, and canvas node.
- Material overview and inherited attachment controls.

Guide: [Material nodes and reader](/guides/materials)

## Organize and review

- **Merge summary**, **Merge & delete**, **Weave highlights**, structured highlights, and multiple downstream highlight modes.
- Condense each selected run into a regular Q&A node in a separate copy. The original graph, decisions and pivots stay intact.
- Graph diagnostics.

Guide: [Merge, highlight, and condense](/guides/organize)

## Models, tools, and memory

- Runtime provider presets, OpenRouter sign-in, Ollama, custom OpenAI-compatible endpoints, `.env` providers, and supported plan connections.
- Global model selection and node-level model pinning; model provenance stored per answer version.
- Web search, scholarly search, vision routing, and local/remote MCP tools.
- Memory as documents: a preferences and an identity document rewritten as facts arrive (with changelog and undo), one dossier per topic written from the labelled conversations (what it is, decisions, where it stands, still open; every line sourced), an inbox for project facts no topic claimed, and the other agents' memory files as read-only sources.
- Recall on an ask: the question's topics bring their dossiers in whole; a detail question adds verbatim excerpts ranked by relevance; every item listed with its cost, removable; three amounts (lean, standard, generous).
- Related conversations per node: the node's terms and topics as chips, model-proposed expansion, cards with open and cite.
- Decision model: one switch, on by default; a Jev-class System One endpoint through an aggregator, the official API, Cloudflare Workers AI, a self-hosted server, or the chat model as an uncalibrated stand-in; six-second timeout and a one-minute breaker, every decision falling back to a rule.
- Topics: a table the person names or the model proposes; labelling by the decision model in the host, in the background; `thoughtdag topics` on the command line.

Guide: [Memory](/guides/memory) · [Models, tools, and memory](/guides/models-tools) · [Connect a model](/setup) · [Decision model](/setup#decision-model)

## Toolbar, menus, and data

- Toolbar access to models, frames, search, language, backup, overflow actions, undo, and redo.
- Overflow menu for annotation visibility, layout, highlight/material overviews, condense, diagnostics, sharing, exports, appearance, memory, and tutorial.
- IndexedDB persistence, automatic folder backup, complete JSON import/export, selected/context-chain Markdown, event CSV, and canvas-file sharing.

Guide: [Interface overview](/guides/interface-overview) · [Data, backup, and sharing](/guides/data-sharing)
