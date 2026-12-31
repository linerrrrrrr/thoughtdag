# Conversation nodes and panel

## Start and continue

Enter a question in an ask box. The question and streamed answer become one conversation node. Ask from that node to continue the same path.

In a canvas node or the details panel, put three backticks (```` ``` ````) on separate lines before and after a passage to display a code block as you type. Press **Shift+Enter** for a new line. Move the caret to either fence line to edit the backticks. They are included when you send the question.

When using Claude Code, ask directly from an earlier turn to start a separate session with the history through that turn. Imported turns also start a branch when the source transcript and turn can be matched. A follow-up to the current turn of a canvas-run session can continue in place. If the original turn cannot be identified, or you edit the context, combine inputs, or change working directories, the new session uses the context on the canvas.

Use the paperclip or paste files into the question input on the start page, canvas node, or side panel. Attachments appear above the question. Click an image thumbnail to see the whole image or switch to its original size to inspect details. Open an attachment to edit its name, image description, or the text sent with the question. For PDF and .docx files, edits apply to the extracted text copy. Choose **Save** to apply your changes. Clicking outside keeps your draft for later, and Escape discards it. You can remove individual attachments before sending. Supported formats include images, PDF, .docx, .ipynb, and text files.

Drag a connection from a node to empty canvas to create an empty child. Enter the next question in that new node and explicitly send it. See [Interface overview](/guides/interface-overview) for where each area sits.

### Add a message while an answer is running

In a side chat or the details panel, type your next message and click **Send** or press **Enter**. It appears above the input and waits for the current answer to finish. Drag a message by its handle to change the order. Press **Esc** to cancel a drag. After reordering, click **Resume**.

If the running task accepts guidance, move the message to the top of the queue. Click **Queue** on that row to switch to **Guide**, then click **Send guidance**. If the task declines the message, it stays in the queue.

### View images and HTML in an answer

Conversation nodes, the details panel, side chats, and the reader show images as they arrive with the answer. Click an image to enlarge it and press **Esc** to return to the conversation. When you switch answer versions, the images and activity history switch with them.

Canvas chat, chapter recognition, to-do conversations, and card side chats also support images. Chapter and to-do proposals appear after the full reply passes validation. Images sent separately with a proposal appear below the explanation and stay out of chapter labels, list items, and card content.

When you export Markdown from the details panel, the file embeds the pictures referenced by the current answer. Pictures from other versions and the activity history stay out of the export.

Expand the activity history above an answer to see which images the model viewed. Consecutive views appear together. When the model supplies a public reasoning summary with images, expand **Reasoning** to read it. Opening these sections leaves your [context settings](/guides/context-control) unchanged.

In sent questions and answers, full HTML pages and code blocks labeled `html` or `htm` appear as static previews once received. Choose **Show source** to copy the code and **Show HTML preview** to return. Static previews run no scripts and load no external resources. A script-only example with no visible content stays in source view.

## Understand a conversation node

The header shows **Chat** or **Agent**, the model that produced the displayed answer and its recorded reasoning effort, when available. Switching versions updates this information. Hover over the header text for details.

- Select a Full or Summary card and click the number on the top-left border to copy it. The adjacent **Context · N sources** button lets you inspect multiple inputs.
- Expand **Name & summary** to edit both fields. The wand fills the draft with AI. Choose **Save** to apply it. The card and details panel share the same draft.
- Use the highlighter in **Highlights**. Below the answer you can regenerate, copy or edit it. An amber indicator means upstream content has changed.
- With **Follow zoom**, zooming out takes you from the full conversation to its name and summary, then to the name alone.

Double-click an empty part of the header or choose **View details** from the list menu at the top right. Double-click again to close details. The separate delete button asks for confirmation.

## Node details {#floating-panel-areas}

Details dock on the right side of the canvas. You can keep the material reader open on the left at the same time. Drag the left edge of the details panel to resize it or double-click that edge to restore its default width.

| Area | Purpose |
|---|---|
| Header status and actions | Inspect the node state and use node-level shortcuts |
| Conversation | Edit the name and summary, read or edit the question and answer, and switch answer versions |
| Highlights in Conversation | Review or delete highlights and choose Reading only, Tag important or Highlights only. See [Highlight and weave](/guides/organize#highlight-and-weave) |
| Materials | Review the token estimate, attachments, recall results and related conversations. Add [materials](/guides/materials) and choose which inherited attachments to include |

Conversation details have no context-node list, context-chain navigation, or source-ordering section. For multiple incoming routes, use the canvas node’s **Context · N sources** entry; see [Control context](/guides/context-control). The header’s **More** menu still offers copying or exporting the context chain.

## Continue from an existing node

Drag a connection from the source node to empty canvas, then enter and send a question in the new node. Create several children from the same source to discuss different directions while keeping the original questions and answers.

Select text in a question, follow-up instruction, or answer, then click **Highlighter** in **Highlights**. The selection is highlighted immediately. Text in code blocks can be marked separately from matching prose.

Open **Highlights** to review excerpts. Long excerpts show two lines on the card and three in the details panel. Choose **Show more** to read one in full. Choose **Branch** beside an excerpt to open its linked question. If several questions share that excerpt, choose one from the menu.

The pen stays on. You can also turn it on first, then drag to mark each passage as you release the mouse. Select the same passage again to remove its highlight. Press Esc or click the pen again to resume ordinary text selection and copying. In the material reader, you can also open **Highlights** beside the pen and delete an entry.

In an HTML file or a web snapshot, select text and click **Highlighter** at the top right of the node. You can do the same in the reader’s **Original** view. Matching passages in **Extracted text** share the same highlights. The canvas stores the marks and leaves the original file unchanged.

Choose **Number + tick**, **Number only** or **Dual track** under **Settings → Node display → Overview ruler**. The dual-track style places headings on the inner track and highlights on the outer track. You can adjust the width of both tracks together. When chapter numbers would overlap, hover over a short tick to reveal its number.

Choose **Overview ruler** from the header menu to see colored bands linking the chapter tree to the original text. **Ruler display** controls chapters, sections and highlights for this node. Click a tick to jump to its source. Drag a heading tick to an existing question to include that heading, its text and its subsections as context. The reference ends at the next heading of equal or higher rank. Drag to empty canvas to start a new question with that reference. Send the question when you're ready.

Highlight ticks can also start connections. In a DOCX, switch on the highlighter in the document toolbar and drag across a passage. Its tick appears when you release the pointer. Click the color arrow beside the pen to choose a color, or click the separate **Erase highlighting** button and drag across the ink you want to remove. Click the active tool again or press Esc to stop marking. Switching back to the pen keeps its last color. Save writes your highlights and text edits to the node document.

## Edit a node

- **Double-click the question** to edit it.
- Use the **pencil button** at the end of an answer to edit that answer.
- **Double-click the blank area of the node header** to open or close details.

Editing upstream content can make dependent answers stale. ThoughtDAG marks them rather than silently presenting them as current.

## Regenerate and compare

**Regenerate in place** adds an answer version to the same node. Use a new sibling node when the alternatives should remain visible side by side. See [Versions, staleness, and replay](/guides/versions-replay).

## Node right-click menu

The right-click menu holds lower-frequency actions. [Interface overview: Nodes](/guides/interface-overview#_3-nodes) explains each item once, so this page only adds two state rules: available actions vary by node type and state, and right-click preserves the browser's native menu when text is selected.
