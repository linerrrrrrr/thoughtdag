# Material nodes and reader

## Add a source

Open **Documents** on the left toolbar, even on an empty canvas. Click a creation option to place the node automatically or drag it to a specific spot. The first option, **Empty document node**, lets you add a file later. The second, **New Markdown node**, lets you write notes directly on the canvas. The DOCX, XLSX, and PPTX options that follow each create a node with a blank file.

Drag, paste, or use the attachment control to add a supported file, image, text, Markdown node, or link snapshot. See [Supported inputs](/reference/supported-inputs) for current format boundaries.

You can also paste text onto the canvas to create a Markdown node. Dropping a `.md` file creates a file node that keeps the original attachment. Notes from older canvases open automatically as Markdown nodes.

A material node shows its source name, type, and connection state. Unwired material remains on the canvas only; it becomes model context when a wire or attachment relationship brings it into a question.

## Use the document header

Open **Node actions** at the top right of a single-file node to open the reader, start a side chat, freeze or unfreeze the document, or download a file. If you have unsaved changes, the menu lists available drafts separately from the saved file.

When editing a DOCX, XLSX or PPTX file, use **Back to reading** to keep your draft or **Save file** to save your changes. Choose **Node actions → Close file** to end the session. Both editor side panels start collapsed. Open **View** to show either panel. In a narrow editor, use the right arrow beside the tabs to find **View**.

## Understand the reader

**Double-click a file, image, or link node** to open the reader. It docks on the left. Drag its right edge to resize it. Use the title menu or select another material on the canvas to switch sources. Selecting a question with a page number scrolls to that page.

Only images (including screenshots), XLSX spreadsheets and PPTX slides have an **Expand to full screen** button in the top right. Use the dock button to return to the canvas. Other materials open beside the canvas and preserve your full-screen preference. On narrow windows the reader automatically covers the canvas.

| Area | Purpose |
|---|---|
| View bar | Switch between the original and the text when available. Tools for clipping, recognition and editing depend on the file type. |
| Reading surface | Display PDF pages, an image, HTML pages, or extracted text while remembering reading position |
| Highlighter | In text view, select a passage and click the pen, or turn on the pen first to mark several passages. Select the same passage again to remove the mark, or delete it from **Highlights** beside the pen |
| Clip to canvas | Save selected text as a Markdown node. |
| Thread band | Show the question chain grown from the source, continue it, and jump to its canvas node; under the text when docked, beside it in full screen |
| Related questions | Open the question count in the header to revisit existing discussions and follow up. |

In the original PDF, DOCX, XLSX, or PPTX preview, a floating toolbar at the bottom shows the current page and page count. Use the arrows to turn pages, or type a page number and press Enter to jump. Use − and + to zoom the document and click the percentage to return to 100%. Canvas zoom stays unchanged.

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

- **Select text** and pause while holding the mouse button down to record time at the selection endpoint. Releasing the button stops the timer. Hovering alone adds no time.
- **Focus frame** records time on text inside the frame. Click inside to move it with the pointer, then click again to pin it.
- **Text lens** magnifies the current character. Press ← or → to step, or hold a key to keep moving. Use the sliders icon next to Text lens to change the hold speed and magnification or step with the arrows in the popover. The popover stays as wide as the reading card when you resize the panel or zoom the canvas. Esc closes the popover and leaves the reading card open. The card shows movement and pauses separately.

The bottom of **Overview** lists time at the selection endpoint, guided movement and stops, and time inside the focus frame. **Include estimated reading** is off by default. The card shows the estimate separately. Turning it on adds estimated time for text visible between two valid selections, excluding time already measured. It adds no selections.

**Reads & pauses** shows counts and percentages by source. Adjusting a selection or highlighting it afterwards counts as one selection. Guided movement adds no selections. A pause that crosses midnight counts once on the day it starts, with its duration split between the two dates.

**Pause tracking** keeps your history. Choose **Resume tracking** to continue. Below the counts, check coverage across the entire document, return to your last position or choose **Clear history for this material**. Coverage counts each selected passage once across all dates. Matching passages appear only after you enter a search term. Select a result to jump to the original text.

Older versions kept only the last time you selected each passage, so the heatmap cannot reconstruct every selection. Past hover time is excluded from the new totals.

## Manage the overview ruler

Choose **Overview ruler** from the document node’s header menu. For a single file you can also use the reader header. The first visit reads saved headings locally. Use **Extract headings** to read them again. For help from a model, select **Identify with AI** and add any instructions. The app sends text to your configured model in batches when you select **Preview chapters**.

For DOCX files, the chapter view uses the reader’s read-only preview of the saved pages. You can turn pages and hover over thumbnails while the app matches the text to the pages. Select a chapter to jump there when matching finishes, or scroll to cancel the jump. Once chapter page numbers appear, you can adjust chapter ranges on the page. If the pages are unavailable or the text cannot be located reliably, you can read by paragraph. Select **Retry** to reload the preview without losing your chapter draft.

The chapter tree on the left connects to passages on the right with colored bands. Select a chapter to locate it, or drag the document overview to scroll. You can review and edit titles, levels and reference boundaries. Low-confidence suggestions start inactive. Closing keeps your draft for this session. **Apply structure** updates marks and references while leaving the file intact.

Under **Ruler display**, changes to the visible heading levels and highlights take effect immediately. Hiding a mark folds branches reachable only through that mark. Show it again to restore them. Click a mark to jump to the source.

## Read HTML with figures and formulas

Keep the HTML file and its figures together in the local canvas folder. If `answer.html` references `figures/a.png`, put the `figures` folder next to `answer.html`. Dragging in the HTML file alone does not copy neighboring files.

The canvas and the reader's **Original** view display embedded images and PNG, JPEG, GIF and WebP files in the same folder or its subfolders. Each HTML file can reference up to 64 distinct local image paths totaling 16 MiB. Reopen the original view to pick up a replacement image. Page scripts are off by default.

Some single-file prototypes rely on embedded scripts to draw the entire page. If you trust the file, select **Start interactive preview** on the file node or in **Original**. The isolated preview cannot load external resources or save your changes. Select **Stop preview** to exit. Start a new preview after the file changes. Text extraction and canvas sharing never run file scripts.

**Extracted text** retains table headers and captions. MathML formulas with TeX annotations become typeset expressions. If the source already contains `�`, check the original material for the missing text.

## Highlight and clip PDF passages

Select text on a PDF page in the canvas or reader, then click **Highlighter**. You can keep marking passages or undo a multi-page highlight in one step. Press Esc to dismiss the selection. Choose **Save** on the file to write annotations to the node's PDF.

Open **Highlights** on the PDF toolbar to see excerpts in page order. Select an excerpt or its page number to jump to the source. When the same PDF is open in the reader, the card’s list navigates the reader. Choose **Branch** to see linked questions. Page margins and connected ruler ticks use the same numbers as the list where space permits.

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
