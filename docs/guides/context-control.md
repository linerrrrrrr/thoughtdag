# Control context

For a worked example, follow [How to edit AI context while keeping past conversations](/tutorials/edit-ai-context).

## Inspect the next request

Inspect the incoming wires on the canvas. When several routes enter a node, its **Context · N sources** entry opens a nearby source card: trace the incoming sources, reorder conversation blocks, and inspect references separately. Closing it leaves the reading panel unchanged.

Conversation details contain no dedicated context-node list or source-ordering section. They retain token estimates, attachments, and recall. Use the detail header’s **More → Copy context / Export** actions when you need the context chain as text; these actions do not generate a new answer.

## Choose a connection purpose

- Drag from a node handle to empty canvas space to continue with a new question on the structural path.
- Drag between two distinct nodes on the same canvas. They can be the same kind. Frames have no ports.
- Use an `@` mention in an ask box to reference a named node.

These defaults apply to an ordinary drag between existing nodes. Conversations include Chat and Agent. Steps include Python, notebook cells, CLI commands, and human and prompt steps in a paradigm. Materials include documents, files, Markdown and web snapshots. Topics have their own row.

| From ↓ / To → | Conversation or step | Material | Mind map topic |
| --- | --- | --- | --- |
| Conversation or step | Single-node reference | Association only | Association only |
| Material | Single-node reference | Association only | Association only |
| Mind map topic | Association only | Association only | Two-way parent–child branch |

Use the designated inputs in fixed layouts and in the paradigm editor. Port orientation only affects routing. Saved wires retain their purposes.

Click a wire and open **Connection purpose** in **Selection properties**. Suppose A already feeds B. The wire between B and C determines what each receives.

| Purpose | Appearance | What the wire carries |
| --- | --- | --- |
| Association only | Dotted, no arrows | No messages, materials, or attachments |
| Single-node reference | Dashed, one arrow | C receives only B’s own content |
| Continue conversation | Solid, one arrow | C receives B and its upstream input A |
| Two-way context | Solid, two arrows | C receives B and A. B also receives C and its upstream inputs |

Two-way connections can form chains. Each node contributes once even if several paths reach it. Each end has its own input order. Connecting nodes never starts a run.

For example, connect a conversation to a document and choose **Continue conversation**. Drag from the document to an existing chat. By default the chat receives only the document’s own available content. Choose **Continue conversation** on the second wire to include the upstream conversation too. Connecting nodes never writes to a document, sends a message, runs code or approves edits.

Drag a heading or highlight tick onto a material or topic to create an association. Switch to a chapter or passage reference to share only that selection. If the range disappears, the wire sends no content. Use an ordinary port for a separate whole-node connection. A highlight dragged directly into a conversation retains its follow-up question behavior.

Mind map branches always use **Two-way context**. A new wire from a topic to a conversation defaults to **Association only**. Use **Single-node reference** for one topic or **Continue conversation** for the connected map and its upstream inputs. With **Two-way context**, the conversation can also reach other nodes through the map. Folding a branch only changes its visibility.

## Change what enters the request

- **Delete a wire** to remove that route while leaving both nodes on the canvas.
- **Archive a node** to keep it stored but exclude it from traversal.
- Change an existing wire to **Association only** to keep the relationship visible. The change takes effect immediately and can be undone.

<img src="../prune-en.gif" alt="Removing one incoming context wire and regenerating the answer" width="100%" loading="lazy"/>

## Verify the effect

After changing a wire, use the same question and model to regenerate, then [compare the previous and new answer versions](/guides/versions-replay#compare-answer-versions). This separates a context intervention from a prompt or model change.

Deleting a wire is not deleting a node: the excluded work remains visible, inspectable, and available to reconnect elsewhere.
