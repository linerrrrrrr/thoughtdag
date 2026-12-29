# Versions, staleness, and replay

## Compare answer versions

**Regenerate in place** adds another answer version to the same node. Switch between versions, remove an unwanted version, or restore an earlier one. Use a [sibling node](/guides/conversations#regenerate-and-compare) when the comparison should remain visible on the canvas.

On the canvas or in the details panel, choose **Edit question** and **Send** to add a version even when the question and model are unchanged. The new request uses your current question, enabled attachments, upstream context and highlight instructions. It excludes earlier answers and tool records from this node. Agents start a fresh session in the same working directory.

## Understand stale answers

Editing an upstream node, switching its active version, or changing a connection can change the context reaching an answer. On the canvas, an amber **Regenerate** icon at the bottom left of an answer means it used earlier context. When there is room, **Upstream changed** appears immediately to the left of the icon. Hover over the icon or focus it with the keyboard to see the explanation.

The original answer may still be useful. Review the changed source and its [input connections](/guides/context-control#inspect-the-next-request) before deciding whether to update it.

## Update a stale node {#replay-dependent-work}

Click **Regenerate** below the answer to generate another version with the current context. The original remains available for comparison.

If you want to update two nodes on the same path, start with the upstream node. Wait for its answer to finish, then click **Regenerate** below the downstream answer so it uses the new input.
