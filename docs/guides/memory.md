# Memory: dossiers, your profile, and recall

Open **⋯ → Memory** to review your profile, project dossiers and past conversations, and to choose what accompanies a question.

## Settings

Turn on **Use only the question and connected content** for all canvases on this device. New questions, queued sends and retries use the question, its attachments and connected content. The canvas omits memory, recall, tool history, default system prompts, canvas rules and tool definitions. Automatic memory updates, summaries, image descriptions and checks for outdated answers are paused. Rules you connect as material and text you put in the question still travel with it.

Saved data and preferences are kept. Turn the switch off to restore the previous settings. Agents start a new session each time and can still use their own instructions, workspace and tools. Manually requested model tasks such as image recognition still use tokens. A change cannot withdraw content already sent to a model.

You can also control the two features separately.

- **Recall past conversations when asking**. Turning this off stops retrieval and ignores saved per-node switches and cached results on retries. When enabled, you can still opt out for one question or node.
- **Use and update long-term memory**. Turning this off keeps your profile out of questions and stops automatic memory updates and dossier merges.
- **Decision model and amount.** Set up the decision model under **Settings → Decision model**. Use the recall control beside the question to choose how much context to bring in. See [Connect a decision model](/setup#decision-model).

## You

Two documents. **Preferences** is how you like things done: language, style, format, tools. **Identity** is who you are: role, field, long-term agenda. When the model records something new, it rewrites the line it refines or contradicts (the newest observation wins) rather than appending; the document keeps a changelog. You can edit either by hand. When long-term memory is enabled, both accompany ordinary questions in the `[Memory]` block.

Memory entries from versions before 0.5 fold into these two documents on first use: preferences and identity by category, project facts into the inbox below. The original list is kept in the app's storage.

## Projects

One row per topic. A topic is a short name and one sentence saying what belongs in it; **Edit topics…** opens the table, lets the model propose topics from your past questions, and runs the labelling: a decision model answers, for every indexed turn, one yes/no per topic. Labelling runs in the background, six hundred turns per click, with progress and errors shown.

Open a row to see its **dossier**:

| Section | What it holds |
|---|---|
| What it is | Two to four sentences |
| Decisions taken | Choices made, newest last; a reversed decision keeps one line saying what replaced what |
| Where it stands | The latest state; the newest turn wins |
| Still open | Questions left unresolved |

Every sentence carries source chips; a chip opens the turn it came from. **Build dossier** has the model read the topic's newest hundred turns and write it. When the topic gains conversations, the row shows *N new turns* and **Update dossier** reads only those; facts the memory judge filed for the topic are merged at the same time, and a dossier merges automatically once six facts are waiting and long-term memory is enabled. **Rebuild from conversations** starts over. Each section can be edited by hand; the changelog records what changed.

Project facts no topic claimed wait in the **inbox** under the list: file one to a topic, or discard it.

## Sources

The local conversation index (how many turns it holds) and the memory files other agents keep for themselves on this machine, read-only. Those files are indexed too, so search and recall reach them.

## Search

The box at the top searches dossiers, conversations and the other agents' memory files in one go. A topic named by the phrase shows its dossier first; hits are grouped by conversation, one line per conversation saying what it was about, the turns unfolding underneath. Every turn can be opened in its mirror or cited onto the canvas as a Markdown node wired into the selected node.

## Recall, on a node

With recall on, an ask does this before sending:

1. Decide which topics the question is about (the decision model, or a topic named in the question).
2. Bring those dossiers in whole, at most two.
3. Decide whether the question asks for a specific detail. If it does, or if no dossier applies, search the index by the question's words, rank the candidates by relevance and bring the best in within the amount.

The panel's **Recall** section says in one line what came in, lists a card per item with its cost, and lets you strike any; the verbatim text is one click away. **How it was chosen** folds the numbers: topics, the detail decision, candidates, what was held back (one click brings it), the amount used. **Bring a few more** adds the next candidates.

**Related conversations**, below it, finds past conversations related to the node on demand: the node's terms as chips, the decision model's pick of topics, one button to let the model expand the query, and cards with open and cite.

## Amount

Recall works within a ceiling on input tokens: **lean** 4k (a dossier and five to eight excerpts), **standard** 12k, **generous** 40k (everything the decision model finds relevant). A small context window caps at two fifths of itself. Choose the amount in the question’s recall menu.

## Where it lives

The index, topic labels and dossiers are files under `~/.thoughtdag`, shared by the desktop app and the DeepSeek Harness plugin. Your profile documents live in the app's own storage. A decision sends only the question and the candidate excerpts to the access you chose; with the decision model off, nothing is sent and every decision falls back to a rule.

From the command line, `thoughtdag topics` prints the topic table and how much of the index carries labels; `thoughtdag topics --of <id>` lists a topic's turns.
