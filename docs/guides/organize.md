# Merge, highlight, and condense

## Merge several nodes

[Box-select the nodes](/guides/canvas-projects#multi-selection-toolbar), then choose **Merge summary** to keep the originals and create a synthesis. Choose **Merge & delete** only when you also intend to remove the selected originals from the canvas.

<img src="../organize-merge-en.png" alt="Two nodes selected on a real ThoughtDAG canvas, with Merge Summary and Merge and Delete in the toolbar" width="100%" loading="lazy"/>

For **Merge & delete**, check the number of original nodes before confirming. Only those originals are removed after a complete synthesis. Unselected descendants stay on the canvas. If generation is interrupted or an original changes while you wait, the originals stay too.

## Highlight and weave

Select text in a node or its [panel](/guides/conversations#floating-panel-areas), then click **Highlighter**. You can also turn the pen on first and mark several passages in a question, follow-up instruction, or answer.

**Reading only** keeps the marks and passes the full original text downstream. **Tag important** labels marked passages in the full text and quotes code selections separately to preserve the original code. **Highlights only** treats each message separately. It passes the marked passages if there are any, or the full message otherwise. You can choose a mode before marking text, and switching modes preserves existing highlights. When selected nodes contain highlights, choose **Weave highlights** to create cited prose from those excerpts.

<img src="../highlight-panel-en.png" alt="Highlighted text and the Highlights area in a real ThoughtDAG node panel" width="100%" loading="lazy"/>

## Condense a path

Open **Condense** to scan consecutive, non-branching conversation segments. Choose the segments to distill. ThoughtDAG creates a **condensed copy** to the right while leaving the original path unchanged.

<img src="../condense-en.gif" alt="Selecting a seven-turn run in the real ThoughtDAG interface, generating a condensed copy, and comparing the original and shorter paths" width="100%" loading="lazy"/>

The recording shows: **open Condense → inspect candidate runs and estimated savings → build the copy → inspect the distill node → compare the original and condensed graphs**. Candidate runs are found by a local structural scan; only writing the distillate calls the selected model.

The condensed copy replaces selected stretches with distilled nodes, keeps protected decisions and pivots, and estimates the resulting token size. The provenance chip on a distill node returns to its source run. After checking the copy, you can [archive](/guides/context-control#change-what-enters-the-request) the original path if it is no longer needed.

Merge, weave, and condense create new representations. Moving or aligning nodes only changes layout.
