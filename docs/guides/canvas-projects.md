# Canvas, navigation, and frames

## Move around the canvas

- Turn on **Pan canvas with the left mouse button** below the lock in the bottom-left controls. Left-drag empty space or a selection to pan. Turn it off to box-select or move the selection again.
- You can also pan by dragging with the middle or right mouse button, or by holding Space while you left-drag.
- **Wheel or two-finger scroll** pans by default; scrolling inside node text still reads that text. In **Settings → Appearance & controls**, turn off **Wheel pans the canvas** to zoom with the wheel.
- **Ctrl/⌘ + scroll or pinch** zooms around the canvas viewport center, including when the pointer is inside a node or editor. On a Magic Mouse, Control + click opens the context menu.
- With the pan button off, **left-drag empty space** to select nodes that fit inside the box. After release, you can switch to **Links** that cross the box or **Frames** that fit inside it. Ctrl / Cmd / Shift adds to the selection, and Ctrl / Cmd + A selects all objects of the current type.
- Select one node on the canvas and press **Tab**. This works like double-clicking the bottom output port. A connected question opens below with the cursor in the new draft. If the node is generating a response, its prompt list opens instead. Nothing is sent automatically.
- With no selection, multiple objects selected or no available bottom output, **Tab** selects the next object. **Shift+Tab** selects the previous one. On a mind map topic, **Tab** still adds a child. Text fields keep their usual keyboard behavior.
- **Drag a node** to change its position.
- Select a conversation or to-do node in Full or Summary view and click its number on the top-left border. You can also right-click a node and choose **Copy node number**, including in Compact view. Paste the number, such as `#5`, into a question on the same canvas.

The minimap and zoom controls provide another way to move through a large graph.

<img src="../map-en.gif" alt="The canvas changes how much detail each node shows as you zoom" width="100%" loading="lazy"/>

## Folder nodes and the file explorer

Open **Canvas files** in the upper left of a local canvas. Each root has a gray background in the tree on the left. The canvas icon marks the canvas folder. A folder with an arrow marks each linked folder. Hover over a root to see its source and full path. Select a directory in the tree or double-click a folder in the file list to update both views. Click the icon to the left of the title to hide the tree. Drag the lower-right corner to resize the panel. Double-click that corner to expand the panel and double-click again to restore its previous size.

The slider below the tree adjusts the canvas folder and all linked folders together. Hover to see the deepest visible level. Drag to preview a level, then release to apply it or press Esc to cancel. The left end shows only roots. The next position shows their direct children. Click **−** or **+** to collapse or expand one level at a time. The slider starts with five levels and extends as you open deeper folders. The two icons on the right **Expand all** and **Collapse all**. The current directory and selected files in the list stay the same.

Both kinds of root show folders and files in the tree. Click a file under a linked root to show its parent folder and select the file in the list. Double-click or press Enter to open a supported file in the system default app.

Click the **Manage folders** icon next to the close button to link a directory. Choose **Add folder node** to pin the current root to the canvas. From a node, **Open in canvas files** shows its current subfolder in the same panel. Deleting a node keeps the files and the folder grant. Removing a linked folder revokes access for its nodes and the panel.

Use the breadcrumbs to return to a parent. The Up button stops at the authorized root. Search the current directory, sort by column, select with Ctrl or Shift, rename with F2, and drag, copy or cut items within the same root. Confirm deletion to move files to the system trash.

Copy files or folders in Windows File Explorer. In the desktop app, open the destination in **Canvas files** or a folder node, click the file list, then press Ctrl + V or click **Paste**. You can also drop items onto an empty part of the list or onto a specific folder. Pasting a path as text does not import a file.

Import keeps the originals and the folder structure. If any file exceeds 192 MiB, the entire batch is rejected before writing begins. A name conflict stops the import, preserving existing files and items already imported.

In the panel's canvas folder, double-click a file to locate its node or add it to the canvas. You can also drag a file onto the canvas or right-click it to choose how to open it. In a linked folder or folder node, double-clicking a supported file opens the system default app, which has its own permissions.

New files in the canvas folder are organized by source.

- Uploading `report.docx` separately to nodes `#12` and `#13` creates independent files at `Attachments/#12/report.docx` and `Attachments/#13/report.docx`. A name collision within a node still gets a distinct filename. Existing bindings keep their paths. Placing the same existing file on the canvas from the file tree creates views of that file.
- Local agents use the originating node number, for example `AI/#12/`. The default locations are `Deliverables` for finished work, `Drafts` for work in progress, and `Scripts` for helper scripts. An explicit destination or request to edit an original file takes precedence. Office edits still use in-app review.

## Change reading distance

Open **Settings → Node display → Canvas typography and dimensions** from the upper-right toolbar and choose **Full node type** in the node overview. Drag across the chart or select **Play zoom preview** to compare the same text in a full node and a summary node. The horizontal axis shows canvas zoom and the vertical axis shows the on-screen font size.

Drag the body point at 100% up or down to set the base font size. The body point at 50% controls how quickly the text shrinks as you zoom out. The summary point at 200% controls how much summary text scales with zoom. You can also focus a point and adjust it with the arrow keys. The dashed line shows compact names for comparison. **Apply** saves the curve across canvases on this device. **Restore defaults** resets the preview and any type settings used by the selected property. Choose **Restore all type settings** to restore both the body and summary curves.

Clear the selection and open **Detail** in the toolbar to set the global level. Choose **Follow zoom** to let unlocked nodes change from full cards to summaries and then to compact names as you zoom out. You can also change the global level at any time in **Settings → Node display**. This browser remembers the global level.

Select one or more nodes and **Detail** applies only to those nodes. The panel title identifies the scope. Choose **Compact**, **Summary**, or **Full** to lock their level, or **Use default** to unlock them. You can undo the change in one step. The project saves each node’s lock. After a box selection, switching to **Links** or **Frames** disables Detail. Switch back to **Nodes** to adjust any nodes in the box. On narrow screens, the same command is available in **More**.

Changing detail levels preserves node positions, connections, and model context and uses existing node summaries. Editors and pending human-input controls stay expanded until the interaction ends. Use a locked node’s reading action to read its content while keeping its lock.

Side chat is available only in **Full** view. **Summary** and **Compact** hide the chat panel and its controls. You can still click the heading and highlight ticks on the right to navigate or drag from them to connect nodes. Return to **Full** to continue your conversation or draft. If the chat quotes another PDF page, you keep your reading position. Click **Show passage** to return to the quote.

## Continue the last thread

If the canvas has at least two nodes and a record of conversation activity, zoom out to see **Continue last thread** at the bottom. Hover to highlight the most recently active conversation node. Click to return to that node at a readable zoom. If the window is wide enough, its details panel also opens.

<img src="../continue-last-thread-en.gif" alt="Clicking Continue last thread on a zoomed-out map, flying back to the most recently active node, and opening its panel" width="100%" loading="lazy"/>

After arriving, continue the conversation directly or choose **Summarize to a Markdown node**. The recap lands as an unconnected Markdown node: it is editable and deletable, but does not enter model context automatically.

Use search and keyboard navigation below when you know the target. Use **Continue last thread** when you are returning after a break and want to resume where the work last changed.

## Create documents and code from the left toolbar

Hover over **Documents** or **Code** on the left toolbar to open its menu, even on an empty canvas. On a touchscreen, tap the icon. Click a creation option for automatic placement or drag it to a specific spot on the canvas.

If you have nodes, frames, or connections selected, only the new node stays selected after you add it. Canceling keeps your original selection. If you select something else while a file loads, the canvas keeps your latest selection.

To keep the menu open, click the icon while hovering over it. The menu briefly lights up and stays open when the pointer moves away. Click the other icon to switch menus. Click the same icon again, click outside or press Esc to close.

- In **Documents**, the first option, **Empty document node**, lets you add a file later. The second, **New Markdown node**, lets you write notes directly on the canvas. The next three options, **New DOCX document**, **New XLSX workbook**, and **New PPTX presentation**, each create a node with a blank file. The last item, **Document settings**, opens **Office documents**.
- In **Code**, choose a Python script, Notebook cell, or CLI command. Creating a node never runs it. The last item, **Code settings**, opens **Code execution**. Choose a default interpreter for new Python scripts and Notebook cells there. Existing nodes keep their settings.

With a button focused, press → or ↓ to open its menu. Move with ↑ and ↓ and press Enter to choose an item. Esc or ← closes the menu and returns focus to its button. Press Esc during a drag to cancel creation.

## Run code on the canvas

After creating a node from the **Code** menu, edit and save the source, then click **Run** when ready. The desktop app and the local development server execute in the current canvas’s working directory. Scripts and cells require a local Python 3 installation.

- Each Python script starts a fresh process. Notebook cells on the same canvas share Python variables in execution order and display their last expression. Run `x = 6` in one cell and `x * 7` in another to see `42`.
- CLI nodes start with `tree`. Use `tree -L 2` for two levels, `tree "Project files" -L 2` for a specific folder, or `pwd` to see the current path. Other commands use PowerShell on Windows and the system sh on macOS and Linux.
- The canvas saves the source and last output. Notebook variables live in the interpreter. After restarting the local service, rerun the cells that define them. A run has a 30-second time limit and a 64 KiB output limit. Stopping an executing cell or reaching either limit resets that canvas’s interpreter.

## Find a node

- Choose **Search** at the top right, or press `Cmd+F` / `Ctrl+F`, to find questions, answers, Markdown nodes, highlights, links, or material names.
- As you type, non-matching nodes fade. Use `↑` / `↓` to choose a result and press `Enter` to fly there, open its panel, and reveal the matching passage.
- Select a node to reveal its structural path toward the root.
- Use the arrow keys to move along structural wires and press `Esc` to step out. See [Keyboard shortcuts](/reference/shortcuts) for the complete list.
- When frames exist, the **Frame navigator** appears at the top right and jumps between named regions.

<img src="../canvas-navigation-en.gif" alt="Searching for a node, opening the frame navigator, and previewing the canvas layout" width="100%" loading="lazy"/>

Use the upper-right toolbar to **search for nodes**, **navigate frames**, or open **Layout** to preview changes.

## Arrange the graph

Open **Layout** in the upper-right toolbar and choose the scope, method, direction, and spacing. Preview the result if needed, then select **Apply layout**. The selection is the default scope when objects are selected; otherwise, the whole canvas is used. Closing the panel preserves unapplied settings drafts. Vertical layouts keep each conversation chain in a column, while horizontal layouts keep it in a row, following wire direction in both cases.

Automatic layout leaves room to the right of cards with chapter or highlight marks. On summary and compact cards, the ruler stays close to its card as you zoom out. When space gets tight, the default ruler drops the dashes beside the chapter numbers, then shows ticks alone. Zooming back in restores the detail and keeps the cards in place.

Turn on **Fixed input area** under **Settings → Node display**. Choose **Source sidebar**, **Top source bar**, or **Input dock** to place the sources beside, above, or outside the conversation. Upstream turns and linked canvas files share one input port, and continuations use a separate output. **Show attachment sources** controls which source details appear on the card.

Choose the **Default path** in **Settings → Connection routing**. Changes apply immediately to all canvases on this device. To change one connection, select it and choose its **Path** in **Selection properties**. A connection with no individual path uses its source node’s **Layout path**, then the device default.

Drag either node in the preview or press Tab to focus it and move it with the arrow keys. Try lining up the nodes vertically, then move one slightly sideways to see how the path bends. Wires follow their ports during a drag and can switch sides on release. Moving the sample nodes leaves the canvas untouched. Switch paths to compare them at the same positions. Mind map branches can connect vertically without changing parentage or context.

- With **Curve**, increase **Curve bend** (default 50%) for a stronger bend in the middle. Higher **Turn timing** values (default 100%) delay the turn. The line always meets the node edge at a right angle.
- With **Elbow**, set **Corner radius** to zero for sharp corners.
- **Straight length at each end** defaults to 2 px for both paths. Zero allows the turn to start at the port. Tight spaces shorten the straight sections while preserving the requested length.
- Turn on **Avoid other nodes** to adjust **Clearance**. The gap can shrink in tight spaces. With avoidance off, lines may cross other nodes.

Use the sliders to fine-tune bend (25–75%), turn timing (50–100%) and straight length (0–8 px). You can type any value from 0 to 100% for either percentage and from 0 to 120 px for straight length. A typed or saved value outside the fine range automatically expands that slider.

Empty or out-of-range fields keep the last valid value active. Reopen Settings in the same session to continue editing. **Reset routing** restores all device routing preferences, including hidden fields, and clears incomplete entries on this page. It preserves individual paths and saved layout choices.

When a node marquee encloses a frame and all its contents, arranging the selection includes that frame. The frame moves and fits its contents, working from the innermost frame outward. When the marquee covers only part of a frame, selected cards stay within its existing bounds. Outside cards clear the frames, including empty ones. You can also select a frame directly to arrange its contents, or choose the whole canvas. Each applied layout is one undo step.

**Align** and **Create frame** appear side by side in Selection properties. Align offers six edge or center alignments and horizontal or vertical distribution, relative to the selection or the visible canvas. Each selected node participates independently. Manual alignment and distribution allow offset chains, reversed spatial order, and overlapping nodes; distribution uses equal gaps even when the gaps are negative. Actions execute immediately, support undo, and preserve context wiring. Linked frames carry their contents using the existing membership rules.

When nodes overlap, click the exposed part of a lower node to select it. It temporarily comes to the front so you can use its buttons or drag its header. Click blank canvas to clear the selection and see the saved layer order.

**Layers** appears beside **Align**. Bring selected nodes or frames forward or backward by one object, or send them to the front or back. Multiple objects retain their relative stacking order. Each command is one undoable step; stacking persists after deselection and reload, without changing positions or context wiring. Changing a frame's layer applies only to the selected frame, not its contents.

After box-selecting one node or frame, drag the exposed tinted space to move it. You can also drag the node by its header or a frame by its title or border. Buttons, inputs, document text and other cards under part of the rectangle keep their usual behavior. With several objects selected, drag the tinted area or the gap between cards to move them together. In the default **Nodes** view, the rectangle moves every fully enclosed node and frame together, including empty frames. To move just the frames and any linked contents, choose **Frames**. Release to keep editing the same selection.

Drag a rectangle on the canvas, or Ctrl, Cmd or Shift-click nodes to build a selection. A picked selection starts with 8 screen CSS pixels of space around the nodes. Drag any outer edge to change the selection range or a corner to adjust both axes. The counts update as objects enter or leave the range. An empty marquee stays on the canvas. You can drag its bottom-right corner all the way to the top-left, release, then drag outward from the same point to select objects again.

Use the size pad by the lower-right corner to resize the selected nodes or frames. Its horizontal rail adjusts width, its vertical rail adjusts height, and a diagonal drag from the center adjusts both. You can also enter dimensions directly. Size limits and aspect locks apply to each object. For a locked node, a corner drag uses the larger relative change in width or height. Each object move or resize is one undo step. Press Escape during a drag to restore its starting state. With the move region or a handle focused, use the arrow keys for 1 canvas unit or Shift + arrow for 10. Compact and summary cards fit their visible content. The full view uses the saved height.

After releasing the mouse, use **Nodes / Links / Frames** to choose fully enclosed nodes or frames, or lines crossing the rectangle. You can switch types even when the current type has no matches. While editing the selection, click a node or line to select it individually.

Closing the selection card, selecting another object, or opening a tool such as **Detail** hides the selection properties and type switch. While editing the range, the rectangle keeps its solid border and translucent fill. Click anywhere on the retained rectangle, including over a card or line, to resume editing with the same type. To clear the rectangle and deselect its objects, click empty canvas outside it once.

The line section of **Selection properties** uses the same purpose options, path diagrams, and label styling as the single-line editor. Different values show **Mixed values**; each changed field saves immediately, including a cleared label, while untouched fields keep their values. There are no Apply or Cancel buttons. Each choice and each continuous label edit is undoable. Special connections keep their fixed purpose. Closing keeps the saved settings; Escape ends label editing without reverting changes. Confirmed deletion removes only the selected lines.

Choose **View details** from the node header menu or the context menu to read it while keeping the selection and Object format panel available. Reading stays on that node while canvas clicks change the selection. Another explicit **View details** action switches the reader; closing it preserves the selection.

To align while you work, start moving an object or adjusting its size, then hold **Ctrl** on Windows/Linux or **Cmd** on macOS. The object snaps to nearby edges, centers, or matching dimensions, and a guide shows the match. Release the key to continue from the snapped position or size.

## Use frames

To group branches within a project, select one or more nodes, then click **Create frame** in **Selection properties**. The new frame surrounds the selected nodes while their positions and context wires stay intact. This action is unavailable if the selection already includes a frame.

New frames start **linked**, so dragging or aligning a frame moves its contents with it. Click the chain button at the top right of the frame to switch to **unlinked** and move the frame on its own.

Membership is spatial: each node or nested frame must fit entirely inside. Enclosed nodes move with a linked frame, while outside nodes stay in place. Moving nodes in or out, or changing frame bounds, changes membership. Overlapping frames can share objects, which are deduplicated for movement, selection, and copying. Frames name, organize, and navigate regions without entering context. Use the **Frame navigator** to jump between named regions. Hiding annotations simplifies the view without deleting content.

Click a frame's title or border to select it; Ctrl / Cmd / Shift adds it to the selection. Empty space inside a frame can start a marquee. Selecting a frame does not select its contents. Double-click its title to rename it, or use the carry icon to change movement behavior. Other properties are centralized in **Frame settings**.

Frame settings contains name, color, size and position, aspect lock, movement behavior, and current membership counts. Names can be cleared. Multiple selected frames can share color, dimensions, ratio lock, and movement behavior; their names are not edited together. Name and geometry inputs retain the Enter-to-commit and Escape-to-cancel conventions.

- **Select contents** selects fully enclosed nodes for explicit content actions such as synthesis, archive, and Markdown export. Frames themselves are excluded from content actions.
- **Select frames and contents** also selects the outer and nested frames, without duplicates.
- **Fit bounds to contents** takes a snapshot of current contents and adjusts the frame with padding. Empty frames are unchanged, contents never move or resize, and locked frames retain their ratio.
- **Duplicate frames only** copies only the selected frames. **Duplicate frames and contents** also copies contained objects and internal edges, and omits outside nodes and boundary edges.
- **Delete frames, keep contents** removes only the frame objects. A mixed selection's deletion confirmation states the separate frame and node counts.

Mixed node/frame selections show counts and a **Nodes / Frames** scope switch. Geometry edits affect only the active type, preventing one width from being applied to both cards and their surrounding frames. Coordinate fields remain unavailable whenever the overall selection contains multiple objects. Moving or aligning linked frames together with selected contents moves each object once.

## Object format panel

Left-drag on empty canvas space to fully enclose nodes. Ctrl / Cmd / Shift-click adds or removes objects, and modifier-drag adds another rectangle to the current selection. A plain marquee replaces the selection. Ctrl / Cmd+A selects all selectable nodes.

Select one or more nodes to adjust their size and position in the **Selection properties** panel on the right. It can collapse without clearing the selection and reopens when the selection changes. It remains available alongside the reading panel. Choose **View details** from the node header menu or the context menu to open its reader. Each panel names its own target. Narrow windows stack them with independent scrolling.

New Chat, Agent and folder nodes start at **800 × 494.43** canvas pixels with the aspect ratio unlocked. Follow-ups keep the source node's width. Their **Full height** is about **0.618** times that width, with a minimum of **240**. For shorter answers, click **Fit** to remove extra space.

Under **Size**, edit width and height in canvas pixels, independently of zoom. Enable **Lock aspect ratio** to keep each selected node's proportions when typing a dimension or dragging a border. In a multi-selection you can resize all nodes at once. Each locked node keeps its own proportions. Dimensions and locks are saved with the canvas.

Choose **1.618** for a golden rectangle or **1.236** for a shape closer to a square, formed by two portrait golden rectangles side by side. If all selected nodes already use the chosen landscape preset, clicking it switches to portrait. Otherwise it sets landscape. New Chat, Agent and folder nodes already use the landscape golden preset, so clicking **1.618** switches them to portrait. The icon shows the next orientation. All selected cards keep their individual widths, positions and minimum heights.

Use the header arrow or press Space with one card selected on the canvas to switch between the summary and the conversation. Click the summary text to edit just the name and summary. Folding leaves other nodes in place.

**Full height** in Selection Properties controls the full conversation. In automatic preview or at a fixed height, the name and highlights share the available space. Choose **Fit** or double-click the bottom edge of a full card to follow the conversation and open sections as they grow or shrink. Choose **Fit** again or double-click the bottom edge again to return to the previous fixed or automatic height and lock setting. On code nodes, **Fit** shows both code and output. Setting a height manually, locking the ratio again or choosing either aspect preset ends fitting.

**Position** edits the top-left X and Y coordinates for a single object. Multi-selection has no shared coordinate fields. Moving a linked frame carries its contents; resizing a frame changes only its bounds. Size and position share one edit boundary: Tab inside it does not commit, Enter or leaving the boundary commits one undoable operation, and Escape discards the draft.

**Align** opens the arrangement menu, and **Create frame** directly surrounds the selected nodes with a frame. Alignment and distribution execute immediately and remain undoable. Content actions stay expanded. The table below explains each action.

| Action | Result |
|---|---|
| **Merge Summary** | Keep the originals and create a synthesis node |
| **Merge & Delete** | Confirm the selection, then remove only the unchanged originals after a complete synthesis |
| **Weave highlights** | When highlights exist, weave the selected excerpts into cited prose |
| **Archive** | Keep the nodes but exclude them from context traversal |
| **Duplicate** | Copy the selection and its internal wires, excluding wires that cross its boundary |
| **Align** | Align or distribute the selected objects, preserving context order |
| **Create frame** | Surround the selected nodes with a named region, retaining positions and wires |
| **Export .md** | Export the selected nodes as Markdown |
| **Delete All** | Delete the selection after confirmation |

Press `Esc` to exit the current edit or card. Once the card has closed and the canvas has focus, `Esc` clears the retained rectangle. Drawing a fresh marquee replaces it. The selection's format panel, alignment menu, and type switch work within the selection. Ctrl/Cmd/Shift still append or toggle objects.

Here, **Merge Summary** and **Weave highlights** create new [content representations](/guides/organize), **Archive** changes [context traversal](/guides/context-control#change-what-enters-the-request), and **Export .md** belongs to [data and sharing](/guides/data-sharing#import-and-export).

## Canvases and recovery

Use the canvas menu to create, rename, switch, or delete canvases. Each canvas keeps its own graph, materials, layout, and history. Use separate canvases for work that should not share a context graph; use branches or frames for directions that still belong together.

Use `Cmd+Z` / `Ctrl+Z` and redo for recent changes. For longer-term recovery, enable [automatic folder backup](/guides/data-sharing#automatic-folder-backup).
