# Privacy and storage

## What stays local

When running from a source checkout, the canvas catalog, nodes, edges, attachment records, and application settings default to the SQLite database at `local-data/data/thoughtdag.sqlite`. The checkout's local browser and Electron entry points share this database. Separate checkouts retain independent libraries. Git ignores `local-data/`. A static web deployment uses browser IndexedDB. Optional folder backup writes `.thoughtdag.json` files.

Personal canvas backups include reading records, which may contain selected text, passage locations, reading counts and pointer dwell times. Read-only shares omit these records. Pausing a material stops recording and keeps its existing records. Clearing the records leaves the original file and annotations intact.

Local installations can select a data root explicitly with an absolute `THOUGHTDAG_HOME` and `THOUGHTDAG_DISK_STORAGE=1`. Existing custom directories retain file storage compatibility. Local addresses and ports that use the same data directory share canvases, attachments, and settings.

To migrate an existing installation into its checkout, close the instances using the old directory and run `node scripts/migrate-project-data.mjs "<old data root>" "<checkout>/local-data/data"`. Migrate each library into its own checkout. For a complete backup, close the app and copy the entire `local-data/data/` directory, including the database, files and bindings.

The first upgrade merges the catalogs from earlier local addresses. Canvases with distinct IDs keep their own entries even when their names match. Verified empty default canvases can be skipped. Retired storage directories are preserved under `browser-storage/legacy-backup/`. The first connection also copies and verifies any eligible browser-only records and retains their originals. Reopening the app after clearing browser data reconnects to the same library. The page offers a retry if the local service is unavailable.

## Document server configuration

Windows x64 starts with local editing. When you select a document server, the server receives copies of documents opened for editing. Use a server you trust.

Installed Windows apps normally read external connections from `%APPDATA%\ThoughtDAG\office-server\office-config.json`. For an installation managed through settings, the app maintains `managed/state.json` in that directory. Both files can contain credentials. Keep them private. The default source desktop location is `local-data/data/desktop-profile/office-server/`. See the [directory rules](office-server-deployment.md#storage) for overrides and legacy locations.

A successful switch saves the mode in `office-mode.json` under the document data root. Drafts remain in `office-sessions/` there. Switching back to local editing retains the server configuration.

## Find a canvas on disk

Open `Canvas Files/` in a source checkout to browse by canvas name. Canvases with identical names have separate folders. The bottom of **Canvas files** shows the current folder path. When browsing the canvas folder or its subfolders, **Open canvas folder** opens the root in the system file manager. Select an entry to copy a relative path such as `Research/interview.md`.

The **Canvas files** panel and folder nodes share the [in-app file explorer](../guides/canvas-projects.md#folder-nodes-and-the-file-explorer). It lists the canvas folder and linked directories separately. Each operation checks the working directories saved for that canvas. Links inside a folder cannot grant access elsewhere. Folder nodes store a folder identifier and display name. HTML exports retain a static card and omit local paths and listings. The operating system controls access in the system file manager and other external apps.

New node uploads go into `Attachments/#<node number>/`. Ordinary local agent runs default to `AI/#<node number>/` for deliverables, drafts and scripts. This default leaves agent permissions and previously saved materials unchanged.

New canvas files live in the data root's `Canvas Files/` directory. Earlier canvases keep their files in `workspaces/`, with named links on filesystems that support them. After a rename in the app, the old and new paths open the same files.

Packaged desktop installs default to IndexedDB in the Electron user profile. Enabling `THOUGHTDAG_DISK_STORAGE=1` with the default data location puts SQLite in the user data directory. The installer includes application files and runtime dependencies.

Organize files directly in your file manager, drag a file or folder onto a folder in the tree, or choose **Move to…**. The app uses filesystem identity to follow moves and preserves the associated nodes, edges and drafts. If a file leaves the folder or its identity cannot be matched, bring it back and use **Locate file**. Archiving or deleting a canvas preserves its visible folder.

Right-click a file or folder to cut, copy, rename or view its properties. Cut and copy in the panel work within a single root. Right-click a destination folder and choose **Paste**, or right-click empty space in the tree to paste at the root. Copies made within the app get a number if the name is taken. **Open with** offers the canvas, the reader and, for supported documents, system apps.

Dragging or pasting items from the system file manager copies the selected items without adding the source folder to the canvas’s working directories. Import stops at the first name conflict and leaves existing files intact. Pasting a path as text does not read the file.

After confirmation, **Delete** moves the file or entire folder to the system trash. Linked nodes stay on the canvas. Restore the original or locate the file to resume syncing. The menu protects the canvas root from deletion.

## Share or edit the graph

In **Canvas files**, select the canvas folder or one of its subfolders and click **Save JSON copy**. The app writes `canvas.thoughtdag.json` at the root of the canvas folder. This action is unavailable while browsing a linked folder. Each subsequent copy receives a new filename. The JSON includes node text, positions, edges, node properties, events and attached files. Send it to a reader or edit it with an AI tool, then select the edited file and import it as a new canvas. Include any loose files that readers also need.

**Settings → Agent execution → Working directory** lists the canvas folder and linked folders. Local agents start in `.thoughtdag/work/` and save deliverables, drafts and scripts in separate [output folders organized by node number](../guides/canvas-projects.md#folder-nodes-and-the-file-explorer).

## Editing a canvas file by number

Importing from another location makes a working copy. Drag the same entry from the file tree more than once or use **Add file node** to place it at multiple positions on the canvas. The file tree lists its nodes by number. Ask a native agent to “edit the conclusion in #12” to address the file. Saving updates its other references. When two in-app editors start from the same version, the first save succeeds and a stale save reports a conflict. External editors control how they write to disk.

You retain control of the original import source. Native agents use their own working directory and permission settings for other files unless you choose a canvas approval mode. Browser-only deployments keep documents in browser storage.

## What can leave the device

Content leaves the device only through a feature that requires transfer:

- a model request to a remote endpoint;
- a search or external tool call;
- a backup folder managed by a third-party sync service;
- an exported file you distribute.

PDF files remain local during ordinary reading. Extracted text or selected material may be sent when it is included in a remote model request.

Sending a question or regenerating a reply in the card editor shares the current card’s text and structure with the selected model. This includes unsaved changes, selected text and speaker notes. Images in slides contribute only their positions and alternative text. Typing, inserting a reply and saving a card do not call the model. Document editing and previews use the configured document service.

## Credentials

Keys configured in the interface are kept in local application data and are not included in normal canvas backups. With disk storage enabled, settings files may contain plaintext keys; restrict operating-system access to the data directory. Review the policy of any model or tool endpoint you connect.

Subscription chat and the local Codex agent share the authorization granted to ThoughtDAG. OAuth credentials are stored per installation under the current user’s `%LOCALAPPDATA%\.thoughtdag\plan-chat\` on Windows or `~/.thoughtdag/plan-chat/` elsewhere. These files contain plaintext tokens. Keep them private. When you use a subscription account for an agent task, the local service passes the access token through the environment of a dedicated child process for that account. The refresh token stays with the local authorization service. ThoughtDAG leaves the external CLI login and global configuration unchanged. Canvases record only the connection and model identifiers for attribution. Signing out removes local tokens and attempts to revoke the remote session. The email, verified account ID, client registration and local number remain for subsequent sign-in. Review limits in [usage settings](https://chatgpt.com/settings/usage).

## Local why index

The CLI and MCP keep rebuildable indexes and caches in `THOUGHTDAG_HOME`, or `~/.thoughtdag` when it is unset, separate from source logs. These may contain historical questions, answers, file paths, and material excerpts—not just filenames.

```bash
thoughtdag purge --cache  # Remove rebuildable caches only
thoughtdag purge          # Remove derived data, not source sessions
```

Later indexing or queries can read source logs again while those logs still exist. Purging the index does not erase source history.

## Harness plugin

The embedded canvas uses browser storage under the Harness web origin. Harness manages its model configuration, credentials, and session logs. The plugin accesses supported logs on the machine running Harness, which need not be the browser client's machine.

Matching history returned by query tools may enter an agent's next model request and be sent to the selected remote provider. New turns through **DeepSeek Harness · Agent** are recorded in Harness logs; editing the canvas does not delete those logs.

## Web demo

The hosted demo uses browser-local canvas storage and browser-direct model connections where supported. It does not provide the full set of desktop-local capabilities.
