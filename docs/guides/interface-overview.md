# Interface overview

Use this page to locate the main areas of the app. The labels and gestures below match the current desktop interface and built-in example canvas.

![ThoughtDAG interface overview](/screenshots/interface-overview/en/interface-overview-en-annotated.png)

> The red labels and dashed leaders are documentation overlays, not part of the ThoughtDAG interface. Open the [unannotated screenshot](/screenshots/interface-overview/en/interface-overview-en.png) to inspect the original UI.

## 1. Toolbar

Use the upper-left toolbar to switch canvases or choose the default answer model. The model menu also has a shortcut to its settings.

Click the pulse icon in a rounded square beside the model picker to open **Tasks and usage**. The number counts running node tasks across all canvases in this window. Tasks and prompt queues you started keep running when you switch canvases. Click a task to return to its canvas and select its node. Open a task marked **Needs input** to respond there. The panel also shows remaining usage, reset times and credits when the connected Codex account provides them.

The upper-right toolbar provides the following controls.

- **Settings** opens a large dialog centered over the canvas. Choose a category under **Canvas** or [**Models and tools**](/guides/models-tools#connect-and-select-a-model). On narrow screens, use the category selector at the top.
- [**Frame navigator**](/guides/canvas-projects#use-frames), shown only when frames exist;
- [**Search nodes**](/guides/canvas-projects#find-a-node) and [**Local auto-backup**](/guides/data-sharing#automatic-folder-backup);
- [**Layout**](/guides/canvas-projects#arrange-the-graph) arranges nodes on the current canvas or within the selection. **Settings → Connection routing** controls the default path, bends and obstacle avoidance across canvases on this device. Dragging either sample node affects only the preview.
- [**More actions**](#more-actions-menu), [undo and redo](/guides/data-sharing#recover-changes).

Under **Settings → Appearance & controls**, choose the language, theme and canvas background. Grid paper also enables node snapping. **Show annotations** controls the visibility of frames and unconnected material nodes. Under **Node display**, choose the default detail level, typography and input area layout.

In full view, click the chat icon in a document, Markdown, or link node’s header to start or resume a side chat. On code and to-do nodes, use **Node actions** in the header. Choose **New side chat** from the node menu for a separate conversation.

Select text in an answer, material, or code preview and click **Ask** beside it. You can also click **Ask about text** in the left toolbar first, then drag over the passage. Selecting the same passage again reopens its conversation. PDF and Office previews need selectable text. Quoting a passage leaves the file’s annotations unchanged. Under **Settings → Appearance & controls → Canvas controls**, you can turn each entry on or off independently. When both are off, you can still start a side chat from a node.

The popup opens beside the selection. If you scroll away, choose **More actions → Show passage** to return to it. When docked, **Show passage** appears in the header and moves into **More actions** if space is tight.

Click the double chevron on the left once to collapse the chat and again to hide the toolbar. While the toolbar is visible, click a chat icon to resume that conversation. Once both are hidden, click **Side chat** on the node to return to your last conversation and draft. Click **×** to close a popup.

A side chat docked on the left fills the visible height of its node. As you pan up or down, the side chat shrinks to its minimum height and stays that size as it moves off the canvas with the node. Pan back to continue editing your draft.

### Make a card from a side chat

Click **Make card** in the upper left of a side chat. The conversation stays on the left. An editable slide opens on the right, or the card you were working on reopens. Use the dropdown next to the file name to switch cards or create a slide card (PPTX) or document card (DOCX). Type directly or click **Add to card** under a reply to insert its text. Both actions work without a model call.

You can also ask the side chat to “Make a vocabulary card from this discussion.” The name above the message box shows which card the conversation uses. If you type a new title and then ask to “Change ‘In a sentence’ to ‘Usage’,” the model receives the version with your new title. Questions and edits in this window include the current card content, including unsaved changes. If you edit the card while the model is responding, the app keeps your latest edits.

Click **Save card** to add the card to the source node’s left sidebar. Click the card icon to read it on its own or the pencil to resume editing. Closing the window keeps a draft for the current session. Save before leaving the project.

If the document service cannot open a newly generated card, click **Save card** to keep the original file. You can still ask questions in read-only mode. Click **Retry** when the service is available to resume editing.

### Update an answer or branch from a side chat

Choose an action in the side chat header. The original Q&A, canvas nodes and downstream context stay unchanged until you confirm.

- **Update answer** → **Apply version**. The preview jumps to the change. Switch to the original answer to compare. Applying keeps the question, earlier versions and side chat. Downstream nodes do not rerun automatically. Material nodes have no answer to update.
- **Branch** → **Create branch**. A separate window keeps the conversation on the left and an editable Q&A on the right. Start writing in an empty chat or review a draft drawn from the discussion. Closing the window keeps your draft. Confirm to create one independent node. The discussion moves to the new node. Only the approved Q&A passes to follow-ups.
- **Update Q&A** → **Apply version**. Continue the same discussion on the new node to revise its Q&A. The previous focus carries over. If you included attachments, review them before generating another draft.

In the preview, expand **Based on turns** to check the sources or select **Adjust** to change the scope. In **⋯**, use **Customize summary** to choose the focus and materials. **Use this turn** and **Write manually** work without a model.

Going back or clicking outside saves update and branch drafts separately. Select the corresponding action to resume. Escape discards the current draft. Select **Stop** during generation or **Undo** in the notification after confirming.

### **More actions** menu

The upper-right **⋯** contains lower-frequency canvas-wide actions:

| Menu item | What it does |
|---|---|
| [**All highlights**](/guides/organize#highlight-and-weave) | Collects every highlight on the canvas for locating, weaving, or Markdown export. Appears only when highlights exist. |
| [**All materials**](/guides/materials#other-material-flows) | Lists files, images, links, and other material nodes and locates them on the canvas. Appears only when material exists. |
| [**Condense**](/guides/organize#condense-a-path) | Combines each selected run into one regular Q&A node in a copy to the right. The original stays unchanged. |
| [**Diagnose canvas**](/features#organize-and-review) | Reports structural issues such as residual edges, shadow references, blind-pool breaches, and unusually long chains; it does not silently repair them. |
| [**Export canvas**](/guides/data-sharing#manual-import-and-export) | Saves the full canvas as a JSON file with an optional read-only mark. |
| [**Share canvas (.html)**](/guides/data-sharing#share-a-canvas-file) | Saves an offline browser view with the sender's global and per-node detail settings. |
| [**Export backup (.json)**](/guides/data-sharing#import-and-export) | Exports the active project's nodes, wires, and content as a local JSON backup for migration or recovery. |
| [**Export event log (.csv)**](/guides/data-sharing#import-and-export) | Exports timestamped asks, generations, highlights, archiving, and other canvas events. Appears only when events exist. |
| [**Memory**](/guides/models-tools#manage-ambient-memory) | Opens cross-canvas ambient memory for viewing, editing, importing, or exporting. When memory is enabled, admitted entries join the system layer of ordinary generations. |
| [**How it works**](/) | Opens the built-in ten-step interaction guide and keyboard shortcuts. |

Menu items depend on what the current canvas contains.


## 2. Canvas

The canvas is the main workspace. Hold the middle or right mouse button and drag to pan, or hold Space and left-drag. The wheel and two-finger scrolling pan by default. Pinch or use ⌘/Ctrl + scroll to zoom. Turn off **Wheel pans the canvas** under **Settings → Appearance & controls** to zoom with the wheel. Left-drag on empty space to box-select, double-click empty space to create a question, and drag a node to reposition it. Select one or more nodes to open [Selection properties](/guides/canvas-projects#object-format-panel), where you can open the **Align** menu or click **Create frame** to group the selected nodes. Zoom controls appear at the bottom, and the minimap can also pan and zoom the view. See [Canvas, navigation, and frames](/guides/canvas-projects) for the complete interaction guide.

## 3. Nodes

The canvas has three main node families:

| Type | What it stores | How to create and open it |
| --- | --- | --- |
| **Conversation** | One question and its answer versions | Ask a question or continue from an existing answer. Double-click the blank area of the header to open [node details](/guides/conversations#floating-panel-areas) |
| **Markdown node** | Editable text or Markdown | Choose **Documents → New Markdown node** on the left toolbar or paste ordinary text onto the canvas |
| **Material** | PDFs, images, Word `.docx`, HTML, Markdown, plain text and common code files, plus web snapshots | Drop or paste a file; pasting a single web URL stores the fetched page and timestamp; double-click to enter the [material reader](/guides/materials#understand-the-reader) |

A question-and-answer node stores one question and its answer versions. **Double-click the question** to edit it; use the **pencil button** at the end of an answer to edit that answer. **Right-click a node** for its action menu; see [Conversation nodes and panel](/guides/conversations#node-right-click-menu).

### Semantic icons on question-and-answer nodes

After a longer answer finishes, ThoughtDAG generates a short map summary in the background and classifies the role that exchange played in the reasoning. When you zoom out, the node displays the corresponding icon:

| Icon | Meaning |
| --- | --- |
| **✦** | Insight: learned or confirmed something |
| **✕** | Ruled out: rejected a hypothesis or option |
| **⚖** | Decision: chose among alternatives |
| **↩** | Pivot: reframed the question or direction |
| **?** | Open: left an unresolved question |

These icons are **not additional node types**. They are semantic navigation marks and do not change the node content or automatically change model context. Short or unclassified exchanges remain neutral dots in the farthest zoom tier.

[Condense](/guides/organize#condense-a-path) creates ordinary Q&A nodes. Their headers, search results and minimap colors follow the same rules as other turns.

![English node right-click menu](/screenshots/interface-overview/en/node-context-menu-en.png)

## 4. Wires

- **Purple solid wire**: primary conversation path carrying full upstream context.
- **Purple dashed wire**: summary reference carrying the referenced question and answer plus the upstream question trail.

Selecting a convertible wire shows its token estimate and conversion action. You can also delete the wire. See [Control context](/guides/context-control).

## 5. Node details {#_5-floating-panel}

[Node details](/guides/conversations#floating-panel-areas) can stay open on the right while you read material on the left. Use **Conversation** to edit the name and summary, review highlights, read the exchange and switch versions. **Materials** shows the token estimate, attachments, recall results and related conversations.

## 6. Continue on the canvas

Drag a connection from the current node to empty canvas to create a child, then enter and send the next question in that node. For a node with multiple inputs, its **Context · N sources** entry opens a separate source card for inspection and ordering; see [Control context](/guides/context-control#inspect-the-next-request).

Continue with [Canvas, navigation, and frames](/guides/canvas-projects), or go directly to [Conversation nodes and panel](/guides/conversations).
