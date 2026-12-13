# Conversation nodes and panel

## Start and continue

Enter a question in an ask box. The question and streamed answer become one conversation node. Ask from that node to continue the same path.

When using Claude Code, ask directly from an earlier turn to start a separate session with the history through that turn. Imported turns also start a branch when the source transcript and turn can be matched. A follow-up to the current turn of a canvas-run session can continue in place. If the original turn cannot be identified, or you edit the context, combine inputs, or change working directories, the new session uses the context on the canvas.

Use the paperclip or paste files into the question input on the start page, canvas node, or side panel. Attachments appear above the question. Click an image thumbnail to see the whole image or switch to its original size to inspect details. Open an attachment to edit its name, image description, or the text sent with the question. For PDF and .docx files, edits apply to the extracted text copy. Choose **Save** to apply your changes. Clicking outside keeps your draft for later, and Escape discards it. You can remove individual attachments before sending. Supported formats include images, PDF, .docx, .ipynb, and text files.

Drag a connection from a node to empty canvas to create an empty child. Enter the next question in that new node and explicitly send it. See [Interface overview](/guides/interface-overview) for where each area sits.

## Understand a conversation node

All ordinary conversation nodes use the same model. The start label follows the current incoming conversation connections; several children are simply different paths through the graph. Connections select context. To update an answer after its context changes, regenerate that node. A question about selected material includes the quotation in its visible question text.

The node card supports quick scanning rather than every control:

- the top shows the node state and actions;
- the body shows the active answer version;
- the Highlights section contains the highlighter. The answer footer has actions for regenerating, copying, and editing the answer.
- each answer version records its model and generation time;
- an amber mark means upstream content changed after this answer was generated;
- semantic zoom folds the full card into a takeaway and then an icon marker.

**Double-click the node** for the complete panel. Use **right-click** for lower-frequency node actions.

## Floating-panel areas

The panel floats above the right side of the canvas without moving nodes. Drag its left edge to resize it; double-click the edge to restore the default width.

| Area | Purpose |
|---|---|
| Header status and actions | Inspect the node state and use node-level shortcuts |
| Question | Read or edit the question; waiting nodes also receive their question here |
| Answer and versions | Read the full answer, switch versions, and inspect the generating model |
| Turn information | Inspect the token estimate and attachment count below the answer |
| Attachments | Add [materials](/guides/materials) and control whether inherited attachments enter this context |
| Highlights | Choose Reading only to keep downstream context unchanged, Tag important, or Highlights only; see [Highlight and weave](/guides/organize#highlight-and-weave) |
| Recall | Review retrieved history and its retrieval state |

Conversation details have no context-node list, context-chain navigation, or source-ordering section. For multiple incoming routes, use the canvas node’s **Context · N sources** entry; see [Control context](/guides/context-control). The header’s **More** menu still offers copying or exporting the context chain.

## Continue from an existing node

Drag a connection from the source node to empty canvas, then enter and send a question in the new node. Create several children from the same source to discuss different directions while keeping the original questions and answers.

Select text in a question, follow-up instruction, or answer, then click **Highlighter** in **Highlights**. The selection is highlighted immediately. Text in code blocks can be marked separately from matching prose.

The pen stays on. You can also turn it on first, then drag to mark each passage as you release the mouse. Select the same passage again to remove its highlight. Press Esc or click the pen again to resume ordinary text selection and copying. In the material reader, you can also open **Highlights** beside the pen and delete an entry.

In an HTML file or a web snapshot, select text and click **Highlighter** at the top right of the node. You can do the same in the reader’s **Original** view. Matching passages in **Extracted text** share the same highlights. The canvas stores the marks and leaves the original file unchanged.

The **overview ruler** on the right of a node shows Markdown headings and highlights in reading order. Blue ticks mark chapters, gray ticks mark sections and yellow ticks mark highlights. Click a tick to jump to its source. Drag a heading tick to an existing question to include that heading, its text and its subsections as context. The reference ends at the next heading of equal or higher rank. Drag to empty canvas to start a new question with that reference. Send the question when you're ready.

Highlight ticks can also start connections. In a DOCX, switch on the highlighter in the document toolbar and drag across a passage. Its tick appears when you release the pointer. Click the color arrow beside the pen to choose a color, or click the separate **Erase highlighting** button and drag across the ink you want to remove. Click the active tool again or press Esc to stop marking. Switching back to the pen keeps its last color. Save writes your highlights and text edits to the node document.

## Edit a node

- **Double-click the question** to edit it.
- Use the **pencil button** at the end of an answer to edit that answer.
- **Double-click the node** to open its floating panel.

Editing upstream content can make dependent answers stale. ThoughtDAG marks them rather than silently presenting them as current.

## Regenerate and compare

**Regenerate in place** adds an answer version to the same node. Use a new sibling node when the alternatives should remain visible side by side. See [Versions, staleness, and replay](/guides/versions-replay).

## Node right-click menu

The right-click menu holds lower-frequency actions. [Interface overview: Nodes](/guides/interface-overview#_3-nodes) explains each item once, so this page only adds two state rules: available actions vary by node type and state, and right-click preserves the browser's native menu when text is selected.
