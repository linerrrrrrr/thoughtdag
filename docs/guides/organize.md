# Merge, highlight, and condense

## Merge several nodes

[Box-select the nodes](/guides/canvas-projects#multi-selection-toolbar), then choose **Merge summary** to keep the originals and create a synthesis. Choose **Merge & delete** only when you also intend to remove the selected originals from the canvas.

<img src="../organize-merge-en.png" alt="Two selected nodes with the merge actions in the selection properties panel" width="100%" loading="lazy"/>

For **Merge & delete**, check the number of original nodes before confirming. Only those originals are removed after a complete synthesis. Unselected descendants stay on the canvas. If generation is interrupted or an original changes while you wait, the originals stay too.

## Delete a node or a branch

Click the trash icon on a card and confirm to remove that card and its connections. To remove several nodes, select them and press Delete or Backspace. Other nodes stay in place.

To remove a conversation branch, right-click its starting node and choose **Delete branch**. This follows **Continue conversation** connections. Nodes that still receive context from another source keep their downstream conversations. Review the count before confirming. Press Escape to cancel. After deletion, use Undo once to restore the nodes and connections.

## Highlight and weave

Select text in a node or its [panel](/guides/conversations#floating-panel-areas), then click **Highlighter**. You can also turn the pen on first and mark several passages in a question, follow-up instruction, or answer.

**Reading only** keeps the marks and passes the full original text downstream. **Tag important** labels marked passages in the full text and quotes code selections separately to preserve the original code. **Highlights only** treats each message separately. It passes the marked passages if there are any, or the full message otherwise. You can choose a mode before marking text, and switching modes preserves existing highlights. When selected nodes contain highlights, choose **Weave highlights** to create cited prose from those excerpts.

In **Tag important** or **Highlights only** mode, drag a connection from a highlight on the edge of a node. Each highlight connection adds a message above your question in both the new node and the conversation panel. Its bubble sits on the right like your own messages and matches the highlight color. When you send your question, the model receives the branch prompt and selected passage first. If the passage repeats, the selection includes its occurrence number.

**Click a highlighted message** to edit the prompt for that connection. The selected passage appears above the editor and stays highlighted inside it. Type before or after the passage and press Shift+Enter for a new line. Even selecting and deleting everything leaves the passage in place. The pencil below the question edits only the question.

Press Enter or click **Confirm** to save and close without sending the question. Choose **Restore default** and confirm to follow the global prompt for this branch. Other branches keep their own prompts.

Click outside to close the editor and keep a draft. Click the message again to resume or press Esc while editing to discard that prompt's draft. Sending a question also saves the pending branch prompts for that question.

**To change the global prompt**, expand **Highlights** and choose **Branch prompt**, or open **Settings → Highlight branches**. This setting applies to branches without their own prompt across all canvases on this device. To restore the built-in prompt, clear the field or choose **Restore default**, then click **Save**.

Saved prompts take effect the next time you send a question or regenerate an answer. Earlier turns keep their original instructions when you continue the conversation.

<img src="../highlight-panel-en.png" alt="Highlighted text and the Highlights area in a real ThoughtDAG node panel" width="100%" loading="lazy"/>

## Condense a path

Open **Condense** to scan consecutive, non-branching conversation segments. Choose the segments to distill. ThoughtDAG creates a **condensed copy** to the right while leaving the original path unchanged.

<img src="../condense-en.gif" alt="Selecting a seven-turn run in the real ThoughtDAG interface, generating a condensed copy, and comparing the original and shorter paths" width="100%" loading="lazy"/>

The recording shows: **open Condense → inspect candidate runs and estimated savings → build the copy → inspect the distill node → compare the original and condensed graphs**. Candidate runs are found by a local structural scan; only writing the distillate calls the selected model.

The condensed copy replaces selected stretches with distilled nodes, keeps protected decisions and pivots, and estimates the resulting token size. The provenance chip on a distill node returns to its source run. After checking the copy, you can [archive](/guides/context-control#change-what-enters-the-request) the original path if it is no longer needed.

Merge, weave, and condense create new representations. Moving or aligning nodes only changes layout.
