# Models, tools, and memory

## Connect and select a model

Open **Settings** in the upper-right toolbar. For a model endpoint, choose **Answer model → API connection**, authorize or enter a key, fetch the model list, and save the models you want to use. See [Connect a model](/setup) for the available connection methods.

For local agents, open **Settings → Agent execution**. Check the active canvas at the top. Open **Local connection** to see detected agents, inspect their model counts, or run discovery again.

- **Working directory** lists the folders shared by local agents on this canvas. The first entry is the fixed canvas folder. Agents start in `.thoughtdag/work/` and organize deliverables, drafts and scripts by node number in the [AI workspace](canvas-projects.md#folder-nodes-and-the-file-explorer). Choose **Add folder** and select a folder, or paste its absolute path in a regular browser. Hover over a shortened path to see the full path. Removing a folder ends sharing and keeps the files on disk.
- **Canvas rules** creates or locates this canvas’s `AGENTS.md` node. You can also use the left toolbar. An existing file needs confirmation before it becomes active. Write your goals, constraints and acceptance criteria, then choose **Save**. Starting with the next turn, agents on this canvas receive the saved text each turn. No wire or copy in an additional folder is needed. API chats do not receive the rules automatically.
- **Agent permissions** apply to one agent on this canvas. Expand its row to choose how it handles approvals. Choose **Use local settings** to clear an override. An agent’s actual permissions still apply to shared directories.
- **Default agent reasoning effort** applies to every canvas on this device. Choose from the levels each agent reports. If an agent has multiple model sources, expand its row to set a source’s own level or follow the agent. You can override that choice for one turn before sending. Models fall back to their own defaults if they do not support a level.

Changes take effect on the next turn. Open **Canvas files** in the toolbar for reading materials and deliverables.

Choose **Stop attaching** under **Canvas rules** to keep the file and node without sending the rules automatically. Saving empty text, archiving the node or deleting it also stops automatic inclusion. Previously sent rules remain in session history.

![Answer model settings with connection options and an empty API key field](../model-connect-en.png)

The upper-left toolbar shows the **default model for new nodes**. Open the model menu, expand a provider or agent and select a model to change the default. To use a different model for one node, select it in that node’s question composer. The shortcut in the model menu opens **Settings → Answer model**, where you can choose the default and manage API connections. Under **Models and tools**, **Decision model** manages auxiliary decisions. **Search, vision & memory** contains web search, image recognition and memory.

![The canvas model picker with models grouped by source](../model-capabilities-en.png)

Generated answers record the model used for each version. Completed Q&A pairs placed on the canvas show their origin. Local models can run without sending model requests to a remote provider. Remote costs and retention follow the endpoint you connect.

## Respond while using another app

When an agent needs approval, a choice, or a reply, the desktop app shows a prompt in the lower-right corner while its window is in the background, minimized, or hidden in the tray. Select **Review request** to respond there or **View on canvas** to return to the question. Dismissing the prompt keeps the request and ordinary drafts on the canvas. Re-enter private fields when you return. Quitting the app stops reminders.

In a browser, go to **Settings → Agent execution → Background alerts** and select **Enable notifications**. Allow notifications and keep the tab open. Click a notification to return to its question.

## Edit canvas nodes with an agent

Choose **Agent execution** on the canvas or in a side chat. Canvas-enabled Codex, Claude Code, Copilot and Pi turns can use the built-in `thoughtdag-canvas` skill. Plain Chat and explicit-context-only turns have no canvas controls.

Describe the result you want on the canvas.

- “Add a Chat and an Agent to the right of #6. Set the Agent to a model that supports high reasoning effort and use high. Reference #6 from both. Leave them unsent.” The new nodes appear on the main canvas even when requested from a side chat. The links determine what context will be sent.
- “Move #7 below #6, make it 560 units wide and align #8 with its top edge.” You can also specify canvas coordinates, offsets, gaps and stacking order.
- “Send #7 and #8. After both reply, send a new Chat comparing their conclusions.” Review the questions, model selections and inputs. Dependent steps wait for their inputs. A follow-up creates a new connected node and preserves the original answer.
- “In paragraph 3 of #12, change ‘pilot’ to ‘trial’ only there.” Review the exact replacement. An open Word document receives an undoable ONLYOFFICE draft edit. Save it to update the original. A closed document is updated after review. Markdown and text files also support paragraph edits.

Review the prompt when the agent needs broader access, sends requests, overwrites content or deletes nodes. If a save fails, keep the canvas open and retry saving. There is no need to resend the question.

Select **Agent execution** in the question composer. Connect a code node to the question or refer to its number. For example, “Change #6 to differentiate x³ with SymPy, then create a Markdown node explaining the result.” Codex can create and edit Python scripts, notebook cells, shell commands and Markdown nodes. Each saved edit appears on the canvas. Expand the changes on a code card to see the added and removed lines, or use canvas Undo to restore a previous version.

Existing output belongs to the last run. Select **Run** on the code node to execute the new source.

### Manage files with an agent

Try “Read the attachment on #12, write a report and put it on the canvas.” Local agents share `canvas_files`. The app supplies a short rule and attachment labels for this turn. Paths are available on demand.

| Action | Purpose |
|---|---|
| `roots` | Show the canvas folder and shared folders available to this turn |
| `list` | Page through one authorized root or subfolder |
| `resolve` | Locate a current input by node number and attachment index |
| `prepare` | Get a new path for a deliverable, draft or script for this node. Existing names are rejected |
| `publish` | Bind the requested deliverable to a file node, reusing the saved file |

The app checks grants and paths at operation time. Removing a folder invalidates its handle. During Office review this tool can only locate other non-Office inputs. Chat and explicit-context-only turns omit the tool. Native shell and file tools retain their own permission controls.

### Turn material into a Q&A

Choose Codex on the open canvas and connect a material or name its number. Try “Create a new Q&A node from the HTML report in #20. Use ‘How does the target method work?’ as the question and use the report body as the answer.”

- **From material** copies a saved Markdown node or converts a local HTML file node to Markdown. Supported figures in HTML are saved with the answer. Local links to files such as PDFs and ZIP archives still depend on the original directory and may break if you move the files. If you manually edited the text provided to the model, only that saved text is copied.
- **Compiled by assistant** identifies a composed answer. Try “Explain the main conclusion of #20 in three sentences and save it as a new Q&A node.”

The new pair stands on its own. You can ask a follow-up or undo the insertion in one step. The original material, conversation and connections stay intact. Inserting the pair makes no additional model request. If the source changes after the agent reads it, check the latest version before trying again.

## Enable search and tools

Every ask box has **web search** and **scholarly search** switches. They determine which retrieval capabilities the generation may use; the model still decides whether to call them for the question. Search progress and supported references remain with the answer. Enable only the tools needed for the current task.

Developers who need additional tools can configure local or remote MCP servers in `mcp.config.json`. Supported transports include stdio and URL-based connections. Tool availability changes **what the model may call**; it does not change which graph paths enter the request. See [Connection mechanism for developers](/setup#connection-mechanism-for-developers).

## Manage ambient memory

Ambient memory admits selected long-lived facts in three categories: preferences, user-stated identity, and project information. Every write produces a visible notification with **Undo**. Project memories stop entering active context after 45 days without an update, but remain in the memory manager.

Open **⋯ → Memory → Use only the question and connected content** to pause automatic context. Turning it off restores the previous preferences. See [Memory settings](/guides/memory#settings) for details.

![Memory settings and the sections for preferences, identity, and projects](../memory-manager-en.png)

Use the memory manager to inspect the entries admitted as ambient memory. Graph wires and ambient memory remain separate layers; conversation details do not display a context tree.

## Keep the layers distinct

- The **model** determines which endpoint generates the answer.
- **Tools** determine which external actions it may call.
- **Ambient memory** can add admitted background facts.
- Graph wires still determine the visible conversation and material paths entering the node.

See [Connect a model](/setup) for the in-app flow, plan routes, and local models. See [Privacy and storage](/reference/privacy-storage) for the data boundary.
