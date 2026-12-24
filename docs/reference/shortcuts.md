# Keyboard shortcuts

In the Windows and Linux desktop app, tap `Alt` to show the menu bar and `Esc` to return to the canvas. On macOS, the application menu is at the top of the screen.

| Action | macOS | Windows / Linux |
|---|---|---|
| Undo | `Cmd+Z` | `Ctrl+Z` |
| Redo | `Cmd+Shift+Z` | `Ctrl+Shift+Z` |
| Copy selected nodes | `Cmd+C` | `Ctrl+C` |
| Paste nodes at the pointer | `Cmd+V` | `Ctrl+V` |
| Search the canvas | `Cmd+F` | `Ctrl+F` |
| Collapse or expand selected node | `Space` | `Space` |
| Regenerate selected node | `R` | `R` |
| Move through connected nodes | Arrow keys | Arrow keys |
| Step out of the current layer | `Esc` | `Esc` |
| Request deletion of selected nodes, wires or frames | `Delete` / `Backspace` | `Delete` / `Backspace` |

When navigating between nodes, arrow keys follow structural wires only. After you click an edge or corner of a node, frame or selection rectangle, arrow keys adjust its size. `Delete` or `Backspace` asks you to confirm deletion of the current selection, even for a single object. Press `Esc` to cancel. Deleting a node removes its connections and keeps unselected downstream nodes. Text fields take priority while you type.

You can paste copied nodes into the same canvas or switch to another canvas and paste there. The copies keep their relative positions and connections between copied nodes. Each paste is one undo step.
