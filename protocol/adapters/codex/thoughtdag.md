---
description: Select a local Codex session file for manual import into a new ThoughtDAG canvas
argument-hint: "[list | session-id-prefix]"
---

[[thoughtdag:command]] (this marker lets the canvas importer prune this command turn — keep it as is)

Reply in the user’s language. Inspect only file names, sizes and modification times within the authorized local scope. Never read, display or summarize session contents. Never copy, edit or serve the files. Keep files and metadata off external services. If selection cannot stay local, give only the manual import steps.

Look for regular files under `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl` by default. This directory spans projects. Treat `$ARGUMENTS` only as a selector.

- `list` shows up to five recent file names, sizes and modification times. Wait for the user to choose. Use modification time only for sorting.
- Match a session ID or prefix against the trailing UUID. With no argument, use only a current thread ID explicitly supplied by the runtime.
- If the ID is unknown or the match is missing or ambiguous, ask for a file name or a choice from `list`. Never request an attachment. One thread can have multiple rollouts.

Once selected, give the relative path. Guide the user through the local ThoughtDAG app. Single-click the current canvas name → **Import backup** → choose that `.jsonl` → review and tick the conversation in **Import conversations** → **Import 1 selected**. Rely on the app’s success message. A successful import creates a new canvas with no automatic updates from the session.
