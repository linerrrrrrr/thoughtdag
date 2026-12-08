# Models, tools, and memory

## Connect and select a model

Open **Settings** in the upper-right toolbar. For a model endpoint, choose **Answer model → API connection**, authorize or enter a key, fetch the model list, and save the models you want to use. For a local agent, choose **Agent execution**. The default agent reasoning effort applies across canvases on this device. Supported models use the selected level on their next run. Codex uses the active canvas’s `.thoughtdag/work/` directory for intermediate files. View its path here and choose the approval mode for connected runs. Open **Canvas files** in the toolbar for reading materials and deliverables. See [Connect a model](/setup) for the available connection methods.

![The model-interface window with provider, plan, local-runtime, and custom-endpoint choices; the API-key field is empty and shows no real credential](../model-connect-en.png)

The upper-left toolbar shows the **default model for new nodes**. Open the model menu, expand a provider or agent and select a model to change the default. To use a different model for one node, select it in that node’s question composer. The shortcut in the model menu opens **Settings → Answer model**, where you can choose the default and manage API connections. Under **Models and tools**, **Decision model** manages auxiliary decisions. **Search, vision & memory** contains web search, image recognition and memory.

![The canvas model picker with models grouped by source](../model-capabilities-en.png)

Each answer version records the model that produced it. Local models can run without sending model requests to a remote provider; remote costs and retention follow the endpoint you connect.

## Edit canvas nodes with an agent

Select **Agent execution** in the question composer. Connect a code node to the question or refer to its number. For example, “Change #6 to differentiate x³ with SymPy, then create a Markdown node explaining the result.” Codex can create and edit Python scripts, notebook cells, shell commands and Markdown nodes. Each saved edit appears on the canvas. Expand the changes on a code card to see the added and removed lines, or use canvas Undo to restore a previous version.

Existing output belongs to the last run. Select **Run** on the code node to execute the new source.

You can also ask Codex to place document files on the canvas. For example, “Split this .docx by chapter and add each chapter as a file node.” It saves the chapter files in the canvas folder and creates a native file node for each one. The nodes retain the original files and use the same reading and editing controls as files added through **Canvas files**. Refer to a file node's number when requesting later changes to its document.

## Enable search and tools

Every ask box has **web search** and **scholarly search** switches. They determine which retrieval capabilities the generation may use; the model still decides whether to call them for the question. Search progress and supported references remain with the answer. Enable only the tools needed for the current task.

Developers who need additional tools can configure local or remote MCP servers in `mcp.config.json`. Supported transports include stdio and URL-based connections. Tool availability changes **what the model may call**; it does not change which graph paths enter the request. See [Connection mechanism for developers](/setup#connection-mechanism-for-developers).

## Manage ambient memory

Ambient memory admits selected long-lived facts in three categories: preferences, user-stated identity, and project information. Every write produces a visible notification with **Undo**. Project memories stop entering active context after 45 days without an update, but remain in the memory manager.

Use the global memory switch, category controls, import/export, or deletion when persistent background context is not appropriate. Machine steps and generated guides are not admitted as ambient memory.

![The memory manager labels preference, project, and identity memories and lets you edit, import, export, or disable them](../memory-manager-en.png)

Use the memory manager to inspect the entries admitted as ambient memory. Graph wires and ambient memory remain separate layers; conversation details do not display a context tree.

## Keep the layers distinct

- The **model** determines which endpoint generates the answer.
- **Tools** determine which external actions it may call.
- **Ambient memory** can add admitted background facts.
- Graph wires still determine the visible conversation and material paths entering the node.

See [Connect a model](/setup) for the in-app flow, plan routes, and local models. See [Privacy and storage](/reference/privacy-storage) for the data boundary.
