# Control context

For a worked example, follow [How to edit AI context while keeping past conversations](/tutorials/edit-ai-context).

## Inspect the next request

Select the receiving node on the canvas. If two or more sources supply context, click **Context · N sources** on the top-left border to trace incoming wires, reorder conversation blocks, and inspect references. Clicking the node number in the same label only copies the number. On narrow cards, look for the merge icon and count. Closing the source card leaves the reading panel unchanged.

Conversation details contain no dedicated context-node list or source-ordering section. They retain token estimates, attachments, and recall. Use the detail header’s **More → Copy context / Export** actions when you need the context chain as text; these actions do not generate a new answer.

## Choose a connection purpose

- Drag from a conversation handle to empty canvas space to continue with a new question.
- Drag between two distinct nodes on the same canvas. Frames have no ports.
- Refer to a node by number in a question, for example `#12`.

Conversations include Chat and Agent. Runnable nodes include scripts, notebook cells and CLI commands. Materials include documents, files, Markdown and web snapshots.

| From ↓ / To → | Conversation | Runnable node | Material | Mind map topic |
| --- | --- | --- | --- | --- |
| Conversation | Single-node reference | Single-node reference | Association only | No connection |
| Runnable node | Single-node reference | Single-node reference | Association only | Association only |
| Material | Single-node reference | Single-node reference | Association only | Association only |
| Mind map topic | No connection | Association only | Association only | Association only |

Linking a topic adds a dotted association. To create a two-way parent–child branch, add a topic, drop a title onto its new parent, change the parent or merge maps. After a merge, the former root ID no longer references the whole map.

Use the designated inputs in fixed layouts. Port orientation only affects routing.

Click a wire and open **Connection purpose** in **Selection properties**. Suppose A already feeds B. The wire between B and C determines what each receives.

| Purpose | Appearance | What the wire carries |
| --- | --- | --- |
| Association only | Dotted, no arrows | No messages, materials, or attachments |
| Single-node reference | Dashed, one arrow | C receives only B’s own content |
| Continue conversation | Solid, one arrow | C receives B and its upstream input A |
| Two-way context | Solid, no arrows | Fixed on parent–child branches within a mind map only |

Connecting nodes never starts a run.

For example, connect a conversation to a document and choose **Continue conversation**. Drag from the document to an existing chat. By default the chat receives only the document’s own available content. Choose **Continue conversation** on the second wire to include the upstream conversation too. Connecting nodes never writes to a document, sends a message, runs code or approves edits.

Drag a heading or highlight tick onto a material to create an association. Switch to a chapter or passage reference to share only that selection. If the range disappears, the wire sends no content. Use an ordinary port for a separate whole-node connection. A highlight dragged directly into a conversation retains its follow-up question behavior.

Chats and agents can reference a mind map by its root number. The current request receives the entire tree, including folded branches and branch labels. Child numbers do not supply content. A reference creates no wire and applies only to the current turn.

## Change what enters the request

Open **Conversation** in the upstream node’s details. Use the buttons next to **Tool record** and **Thinking** to choose what to pass on independently. Hover over a button or tab to it for details. Your selection applies to new questions and regenerated downstream answers. Existing answers stay unchanged.

Thinking starts off for each answer version. If only a public summary is available, the button passes on that summary. A token count alone leaves the button unavailable. **Use only the question and connected content** pauses both choices and preserves them for later.

- **Delete a wire** to remove that route while leaving both nodes on the canvas.
- **Archive a node** to keep it stored but exclude it from traversal.
- Change an existing wire to **Association only** to keep the relationship visible. The change takes effect immediately and can be undone.

<img src="../prune-en.gif" alt="Removing one incoming context wire and regenerating the answer" width="100%" loading="lazy"/>

## Verify the effect

After changing a wire, use the same question and model to regenerate, then [compare the previous and new answer versions](/guides/versions-replay#compare-answer-versions). This separates a context intervention from a prompt or model change.

Deleting a wire is not deleting a node: the excluded work remains visible, inspectable, and available to reconnect elsewhere.
