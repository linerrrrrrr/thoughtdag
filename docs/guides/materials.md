# Material nodes and reader

## Add a source

Open **Documents** on the left toolbar, even on an empty canvas. Click a creation option to place the node automatically or drag it to a specific spot. The first option, **Empty document node**, lets you add a file later. The second, **New Markdown node**, lets you write notes directly on the canvas. The DOCX, XLSX, and PPTX options that follow each create a node with a blank file.

New and imported PPTX files start in **800 × 800** nodes. XLSX nodes start in landscape with a **1.236** aspect ratio. Drag the edges to resize freely or lock the aspect ratio in Selection Properties.

Drag, paste, or use the attachment control to add a supported file, image, text, Markdown node, or link snapshot. See [Supported inputs](/reference/supported-inputs) for current format boundaries.

You can also paste text onto the canvas to create a Markdown node. Dropping a `.md` file creates a file node that keeps the original attachment. Notes from older canvases open automatically as Markdown nodes.

While editing a Markdown node, double-click its bottom edge or choose **Fit** in Selection Properties to show the entire draft. The node grows and shrinks as you edit. Double-click the bottom edge again to restore its previous height. Resizing leaves the draft unsaved. After you click **Save**, the canvas and reader preserve line breaks and blank lines between paragraphs.

A material node shows its source name, type, and connection state. Unwired material remains on the canvas only; it becomes model context when a wire or attachment relationship brings it into a question.

## Use the document header

Choose **… → View details** in the document node or double-click an empty part of its header to open the document on the left. To collapse an open side chat, click the double arrow on the left.

| Task | Direct controls | In the **…** menu |
| --- | --- | --- |
| Read a file | Click the pen labeled **Edit document** at the bottom right. You can also double-click the preview in a node. Double-clicking text in the reader selects a word. | Overview ruler, reading statistics, freeze or unfreeze, downloads and document settings |
| Edit a file | **← Back to reading** keeps the draft without writing to the file. **Save file** writes the changes and keeps the editor open. | Navigation to a sheet or slide when available, and **Close file** |
| Resume editing | Click **Continue editing** at the bottom right. Use **Continue editing here** to take over the same draft from the other view. Unsaved drafts can also be saved from the header. | Separate downloads for the current draft and saved file |
| Leave the reader | Use the location button to find the source node. Click **×** to close the reader and continue on the canvas. | Choose **Close file** to end the session. If there are unsaved changes, choose whether to save, discard or cancel. |

Frozen and read-only files support viewing and downloads. If the editor fails to connect, you can retry or keep reading. While editing a node, the **…** menu keeps removing the file and deleting the node separate.

The editing toolbar stays open by default. Double-click the **Home** tab to collapse or pin it. Both side panels start hidden. Open **View** to show either panel. In a narrow editor, use the right arrow beside the tabs to find **View**.

When editing a DOCX file in the desktop app, use **View** to show the left and right panels independently. If you don’t see the options, click **More** at the right end of the ribbon. The panels stay as you left them when you move between the node and the reader, close the reader or choose **Continue editing**. After you choose **Close file**, both panels start hidden the next time you edit the file.

The toolbar, menus and status bar follow the app’s light, dark or system setting. You can keep editing in place while changing the appearance. Pages, cells and slides retain their original colors. If you previously chose an editor theme on a separate document server, set the interface theme back to the system setting under **View**.

When reading a PPTX, click a thumbnail at the bottom of the node or reader to switch slides. Scrolling or using the page controls updates the selected thumbnail. With a thumbnail focused, press the left or right arrow key to change slides or Home and End to reach the first and last slides. The local editor opens on the current slide. If its thumbnail strip folds away, increase the height of the window or node to bring it back.

## Understand the reader

**Double-click the header of a file, image, or link node** to open the reader. It docks on the left. **Double-click the right edge** to widen the reader to fit the content. Double-click again to restore the previous width, or drag the edge to adjust it. Use the title menu or select another material on the canvas to switch sources. Selecting a question with a page number scrolls to that page.

When reading a DOCX, XLSX, PPTX or PDF, hover over the filename for the full name and size. Open **… (More document actions)** for the overview ruler, reading history, freeze or unfreeze, and downloads. Office settings and Close file are also in this menu. The number beside the conversation icon shows how many questions relate to this file. Use the location button to find the source node on the canvas. The × button closes only the reader.

When editing a DOCX file, double-clicking the right edge fits the current page at its existing zoom level. The reader leaves room for the canvas and any open details panel.

When an XLSX workbook has several visible sheets, select a tab at the bottom of the node or the reader. Both views show the same sheet. Use the wheel or the arrows at either end to scroll through the tabs. With a tab focused, use the left and right arrow keys to switch sheets or Home and End to reach the first and last sheets. The page counter covers just the current sheet. Switching sheets leaves the workbook unchanged.

While editing a spreadsheet or presentation, choose **Go to worksheet** or **Go to slide** from **More document actions** and select a destination. Save any changes first.

Only images (including screenshots), XLSX spreadsheets and PPTX slides have an **Expand to full screen** button in the top right. Use the dock button to return to the canvas. Other materials open beside the canvas and preserve your full-screen preference. On narrow windows the reader automatically covers the canvas.

| Area | Purpose |
|---|---|
| View bar | Switch between the original and the text when available. Tools for clipping, recognition and editing depend on the file type. |
| Reading surface | Display PDF pages, an image, HTML pages, or extracted text while remembering reading position |
| Highlighter | In text view, select a passage and click the pen, or turn on the pen first to mark several passages. Select the same passage again to remove the mark, or delete it from **Highlights** beside the pen |
| Clip to canvas | Save selected text as a Markdown node. |
| Thread band | Show the question chain grown from the source, continue it, and jump to its canvas node; under the text when docked, beside it in full screen |
| Related questions | Open the question count in the header to revisit existing discussions and follow up. |

In the original PDF, DOCX, XLSX, or PPTX preview, a compact toolbar in the upper left of the document shows the current page and page count. Use the arrows to turn pages, or type a page number and press Enter to jump. Use − and + to zoom the document and click the percentage to return to 100%. Canvas zoom stays unchanged.

In a DOCX, XLSX or PPTX preview, choose **Highlighter** beside the page controls and select text. Click the swatch next to the pen to choose a color for your next mark. On pages with no selectable text, drag a rectangle. Choose **Eraser** and click a mark on the page, or click the eraser beside its entry in the list. Click the active tool again or press Esc to exit. Marks stay on the canvas and appear only on the matching file version or draft. The original file and its text formatting stay unchanged.

The **Highlights** button at the upper left always shows the count. You can open the list even at zero. Click an excerpt or page number to jump to the passage in the current node or reader. The canvas eraser leaves DOCX highlights labeled **In file** intact. Click one to locate it, then open the editor to change its formatting. While editing in a node, click **Back to reading** in the header, then **Highlights**. In the left reader, you can also choose **… → Back to reading and highlights**. Both paths keep your draft.

PDF and image views also expose relevant zoom, region-clipping, and recognition controls. When a scanned PDF has no selectable text, switch to extracted text or use recognition; recognition and image understanding that call a model use your [model configuration](/guides/models-tools#connect-and-select-a-model).

## Select text while reading and editing

Dragging across text counts as a read even when the activity panel is closed. In a Markdown node or the reader, drag or extend a selection with Shift while editing. The built-in document editor also tracks text selections. Selecting cells alone does not count.

During editing, a selection counts after it stays in place for about 450 ms. Extending it counts as one pass. Copying, cutting, pasting, deleting, replacing or starting composition on that selection cancels the pass. Typing, moving the caret and using Select All do not count. New draft passages enter the record only after saving. Only passages that can still be located carry over to a new revision.

## Review PDF reading activity

Tracking is on by default. The node and reader share the same PDF history. Open **Reading activity** from the top-right menu or the side rail. Both **Overview** and **Reads & pauses** show the last 30 days. Tracking continues in either view.

**Overview** shows daily trends above a continuous calendar. Each row starts on Monday. A taller card reveals more weeks. As the card gets shorter, the calendar disappears first, followed by the chart and then individual time rows.

Select **Time** or **Count** to change the metric for the chart, calendar and heatmap. Hover over a bar or date to see the time and selection count for that day. Click to pin it. Click again or press Esc to unpin. If the other view does not show that date, it shifts to include it. Your place in the PDF and the time range for the heatmap and breakdown stay the same. Use the left and right arrow keys to move by day or the up and down arrows in the calendar to move by week.

Statistics and side chats share a resizable panel to the left of the node. Click the double chevron once to collapse the card and again to hide the toolbar. Tracking continues when you collapse the card or switch to a side chat. Reopening the card restores your display choices.

**Focus frame** and **Text lens** appear in the first row of the card body in both views. Collapsing the card or switching to a chat stops these tools, their shortcuts and their timers. Ordinary text selections still count.

The **Heatmap** controls stay below the reading tools. Drag the slider to change opacity or select the color scale to change the palette. At **0%**, the heatmap disappears from the PDF and the overview, and heatmap processing stops. Use the button beside the slider to show or hide the **document overview** independently. You can still preview and jump to passages at 0%.

The overview on the right shows nearby pages. Shading marks the visible passage. Hover to preview a passage, click outside the shading to jump, or drag the shaded area to move through the text. Press Esc during a drag to return to your starting point. For longer jumps, use the PDF scrollbar or enter a page number. The text lens continues from the text in view.

- **Select text** and pause while holding the mouse button down to record time at the selection endpoint. Releasing the button stops the timer. Hovering alone adds no time.
- **Focus frame** records time on text inside the frame. Click inside to move it with the pointer, then click again to pin it.
- **Text lens** magnifies the current character. Press ← or → to step, or hold a key to keep moving. Use the sliders icon next to Text lens to change the hold speed and magnification or step with the arrows in the popover. The popover stays as wide as the reading card when you resize the panel or zoom the canvas. Esc closes the popover and leaves the reading card open. The card shows movement and pauses separately.

The bottom of **Overview** lists time at the selection endpoint, guided movement and stops, and time inside the focus frame. **Include estimated reading** is off by default. The card shows the estimate separately. Turning it on adds estimated time for text visible between two valid selections, excluding time already measured. It adds no selections.

**Reads & pauses** shows counts and percentages by source. Adjusting a selection or highlighting it afterwards counts as one selection. Guided movement adds no selections. A pause that crosses midnight counts once on the day it starts, with its duration split between the two dates.

**Pause tracking** keeps your history. Choose **Resume tracking** to continue. Below the counts, check coverage across the entire document, return to your last position or choose **Clear history for this material**. Coverage counts each selected passage once across all dates. Matching passages appear only after you enter a search term. Select a result to jump to the original text.

Older versions kept only the last time you selected each passage, so the heatmap cannot reconstruct every selection. Past hover time is excluded from the new totals.

## Manage the overview ruler

Choose **Overview ruler** from the document node’s header menu. For a single file you can also use the reader header. The first visit and **Extract headings** read saved headings locally without an AI connection.

Select **Identify with AI** in the window with the chapter tree and Sankey diagram. Type a message in the card on the left. Select Send or press Enter to ask a question. Shift + Enter inserts a line break. Opening the card sends no text. Selecting a chapter in the tree shows its title above the input. Select × beside the title to return to the whole document.

Select the **Preview prompt** icon in the card header to inspect the question, headings, numbered source text and up to six completed turns in the same scope. A long document may include only the beginning. The `rows` field shows the text included in this request and `totalRows` gives the total number of rows in scope. If the model suggests reading more, the card shows the expected request count. Select **Read source** to send all text in scope in batches.

The model can answer directly. When it returns chapters or ruler labels, open the preview below the reply to review them. Select **Add to draft**, make any adjustments and select **Apply structure** to save.

Choose a connection and model at the bottom of the input. The app remembers the last model used on this device separately for documents and individual chapters. **Automatic** shows the first choice and may retry a failed API request on another connection if no text has arrived. Selecting a specific model stops retries on other connections. Add a connection under **Settings → Model sources → API connections** or sign in under **Subscriptions**. These choices are independent of the default answer model and the vision model for scanned pages.

The card displays text as it arrives. **Waiting for first text** means the app has yet to receive any response text. Open **Prompts and responses** to inspect messages, raw responses, elapsed time and update counts, or export JSON. Interrupted replies are excluded from proposals and future context. To keep a batch run, export its log before the next run or before closing the chapter structure window. The exported file includes source text.

Numbered ruler styles show Latin letters and digits only. Labels keep their case and leading zeros. Two consecutive sections can both use `01` and still link to different passages. The tree and tooltips keep the titles. Chat is saved locally for each material. Confirm **Clear chat** to remove the current input and messages while keeping the chapter draft and applied labels.

For DOCX files, the chapter view uses the reader’s read-only preview of the saved pages. You can turn pages and hover over thumbnails while the app matches the text to the pages. Select a chapter to jump there when matching finishes, or scroll to cancel the jump. Once chapter page numbers appear, you can adjust chapter ranges on the page. If the pages are unavailable or the text cannot be located reliably, you can read by paragraph. Select **Retry** to reload the preview without losing your chapter draft.

The tree follows the document in reading order. Expand a chapter to see its sections below and to the right. Each band leads to the corresponding passage, and the vertical line in the margin marks the whole chapter. Collapse the chapter to combine its bands. Select a chapter to jump to its text, or select a band to keep your reading position. Drag the document overview to scroll.

You can review and edit titles, levels and reference boundaries. Low-confidence suggestions start inactive. Closing keeps your draft for this session. **Apply structure** updates marks and references while leaving the file intact.

Under **Ruler display**, changes to the visible heading levels and highlights take effect immediately. Hiding a mark folds branches reachable only through that mark. Show it again to restore them. Click a mark to jump to the source.

Nearby headings and highlights share a ruler mark with up to five strokes. Hover to see the count. Click the mark to see the passages in document order. Click a row to jump to it, drag a row to reference it, or check several rows and drag them together.

You can also drag the mark first and choose passages from the same list when you release it. On empty canvas, create a node with an unsent question. On an existing node, add more references. Passages already linked to the node are marked and cannot be added twice. Press Esc to cancel.

Each mark has one line and one arrow per destination. Click a yellow reference in the destination node to edit its prompt independently. Deleting the line removes all references on that line together. You can undo the deletion.

## Read HTML with figures and formulas

Keep the HTML file and its figures together in the local canvas folder. If `answer.html` references `figures/a.png`, put the `figures` folder next to `answer.html`. Dragging in the HTML file alone does not copy neighboring files.

The canvas and the reader's **Original** view display embedded images and PNG, JPEG, GIF and WebP files in the same folder or its subfolders. Each HTML file can reference up to 64 distinct local image paths totaling 16 MiB. Reopen the original view to pick up a replacement image. Page scripts are off by default.

Some single-file prototypes rely on embedded scripts to draw the entire page. If you trust the file, select **Start interactive preview** on the file node or in **Original**. The isolated preview cannot load external resources or save your changes. Select **Stop preview** to exit. Start a new preview after the file changes. Text extraction and canvas sharing never run file scripts.

**Extracted text** retains table headers and captions. MathML formulas with TeX annotations become typeset expressions. If the source already contains `�`, check the original material for the missing text.

## Highlight and clip PDF passages

In the canvas or reader, click the color dot beside **Highlighter** at the upper left of the PDF to choose a color for new marks. Select text on a PDF page, then click **Highlighter**. You can keep marking passages or undo a multi-page highlight in one step. Press Esc to dismiss the selection. Choose **Save** on the file to write annotations to the node's PDF.

Open **Highlights** on the PDF toolbar to see excerpts in page order. The list opens even when the count is zero. Select an excerpt or its page number to jump to the source. When the same PDF is open in the reader, the card’s list navigates the reader. Choose **Branch** to see linked questions. Page margins and connected ruler ticks use the same numbers as the list where space permits.

1. **Double-click the PDF node** to open the reader.
2. Select text and choose **Clip to canvas**. For an image, choose **Clip area**, draw and adjust a rectangle, then click **Extract**.
3. On the new node, click the page number to return to the source.

## Extract reusable evidence

On a PDF page, release the mouse to keep the selection. Drag inside the frame to move it, or drag any edge or corner to resize it. The toolbar just below the bottom-right corner shows the output dimensions in pixels.

Click **Copy** to put the image on the clipboard and keep the selection without creating a node. Click **Extract** to create a PNG file node linked to the source. Both actions render the original PDF page at 300 DPI. Changing the column width or zoom leaves the output for the same region unchanged.

Click **Cancel** to exit. During a drag, Esc undoes that adjustment. After release, Esc exits clipping mode.

On images and web pages, release the mouse to create the clip. Press Esc during a drag to cancel.

An extracted passage or image region becomes its own canvas node while retaining source provenance. It can be connected to later questions without repeatedly attaching the whole document.

## Other material flows

- Paste a URL to keep a time-stamped link snapshot.
- Add a Markdown node for your own wording or decisions.
- Add an image; a configured vision model can create companion text for text-only downstream models.
- Export unsupported presentation formats to PDF or HTML before importing.

The file remains the source; extracted nodes are selected evidence. Keeping those roles separate makes later context easier to inspect.
