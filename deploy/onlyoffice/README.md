# ONLYOFFICE document service

ThoughtDAG uses one editor family for DOCX, XLSX and PPTX across the canvas,
reader and attachment details. This guide covers Document Server. For local
editing on Windows x64, see the [native runtime guide](../../docs/reference/office-native-validation.md).
The [deployment guide](../../docs/reference/office-server-deployment.md) also covers
the optional offline server bundle and managed installation.

This configuration embeds the complete ONLYOFFICE Docs document editor in
ThoughtDAG. Its own document engine owns text, equations, pagination, caret,
keyboard commands and undo. The integration does not translate an existing
equation into HTML, MathML or LaTeX before opening it. Source and saved files
remain DOCX packages.

The Compose file is a local development deployment. The document service is a
separate process; adding an npm package alone does not provide its conversion,
collaboration and save services. See the official [integration architecture],
[Docker setup] and [Docker tags]. The default image is pinned to
`onlyoffice/documentserver:10.0.0.1` at digest
`sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3`;
update and revalidate it deliberately. The integration uses the unmodified
official document engine.

## Start

Use a working Docker Engine or Docker Desktop with Compose. In the repository
root, copy `.env.example` to `.env` if needed. Generate a private key:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set the following in `.env`. Replace the placeholder with the generated key;
use an unquoted value because the application's environment loader reads
literal values.

```dotenv
ONLYOFFICE_URL=http://127.0.0.1:8080
ONLYOFFICE_INTERNAL_URL=http://127.0.0.1:8080
ONLYOFFICE_CALLBACK_BASE_URL=http://host.docker.internal:3002
ONLYOFFICE_CALLBACK_HOST=0.0.0.0
ONLYOFFICE_CALLBACK_PORT=3002
ONLYOFFICE_JWT_SECRET=replace-with-the-generated-private-key
```

Then run:

```sh
docker compose --env-file .env -f deploy/onlyoffice/compose.yaml up -d --wait
npm run server
```

Start the frontend in a second terminal:

```sh
npm run dev
```

The initial container startup generates fonts, themes and JavaScript caches,
then restarts its document workers. The supplied health check waits until the
pinned image's entrypoint reaches its final log-tail stage as well as passing
the HTTP check. This prevents `up --wait` from returning during that restart.
Revalidate this image-specific startup check when changing the image version.
Automatic plugin installation is disabled so startup does not wait on external
plugin catalogs. Document and equation editing are provided by the built-in
engine and do not need that installer.

Open an existing DOCX attachment in the document reader, or double-click its
canvas document surface to enter the embedded editor. Equations are edited in
the document engine's own equation region. The host's save command waits for a
completed DOCX callback, then commits the returned file through the existing
attachment storage pipeline. The editor's explicit Save action is also tracked
separately from automatic draft callbacks.

The host selects the mode at runtime. With both modes available, choose the
document service in document settings after closing active editing sessions.
A static site needs a connected host to edit. When the selected mode is
unavailable, the app offers retry and download and preserves the source file.

## Installed desktop app

Windows x64 builds include the local runtime. To connect an existing Document
Server, create `office-server/office-config.json` under the active Electron
`userData` directory. On Windows the default installed path is
`%APPDATA%\ThoughtDAG\office-server\office-config.json` unless a data
location was explicitly selected. An existing `--user-data-dir` profile uses
that directory; a configured data root may use its `desktop-profile` directory.
Use the active profile so existing canvases and drafts remain in place.

The older `userData/office-config.json` still works on its own. Quit the
desktop app before moving it into the new subdirectory. The app rejects
duplicate configurations. Each client needs its own callback listener.
Keep credentials private and outside build artifacts and canvas folders.

For an app-managed service, confirm installation in the document settings.
The manager owns `userData/office-server/managed/state.json` and the matching
engine resources. A standalone backend defaults to the document data root
for managed deployments. Existing `<data root>/office-deployment/state.json`
deployments stay in place until explicitly removed. Conflicting records block
management. Leave these records to the manager. External configuration disables
managed operations. See the [directory rules](../../docs/reference/office-server-deployment.md#storage).

For the local Docker deployment above, the file is:

```json
{
  "version": 1,
  "url": "http://127.0.0.1:8080",
  "internalUrl": "http://127.0.0.1:8080",
  "jwtSecret": "replace-with-the-same-generated-private-key",
  "callbackBaseUrl": "http://host.docker.internal:3002",
  "callbackHost": "0.0.0.0",
  "callbackPort": 3002
}
```

Replace `jwtSecret` with the same key used by Document Server, then fully quit
and restart the desktop app. Hiding its window to the tray does not restart the
host. The main process validates this file and supplies only the fixed document
service settings to its child process. Nothing in this file is exposed through
the renderer bridge, and it is outside the app payload so application updates
do not replace it. Keep the file private to the current OS user.

`version`, `url`, `jwtSecret` and `callbackBaseUrl` are required. `internalUrl`
defaults to `url`; `callbackHost` defaults to `127.0.0.1`; `callbackPort` defaults
to `3002`. URLs must be HTTP(S), without embedded credentials, query or fragment.
The callback listener may bind an IP address or `localhost`, with a port from
1 to 65535. The shared key must contain at least 32 characters. Unsupported
fields, malformed JSON and invalid values produce an explicit startup error
that names the configuration file without repeating its contents.

These file settings override the corresponding inherited environment values.
With no file, the existing environment configuration still works. A saved
mode choice takes precedence. On first launch the host defaults to local when
the native runtime is installed, or to the configured service on hosts
without it. Failed connections leave the selected mode unchanged.

The three addresses still need to be mutually reachable. A remote Document
Server cannot download from or post callbacks to a user's `localhost`; it
needs a deliberately provisioned document gateway reachable from that server.
This configuration does not create a tunnel or publish ThoughtDAG's control
API. A local service remains the supported out-of-the-box desktop arrangement.

### Document fonts

The document service needs the fonts used by a document to reproduce its text
and math metrics. A DOCX may reference fonts without embedding them. Keep
custom fonts in the persistent `document-fonts` volume. To install a local font
directory in an already running service:

```sh
docker compose --env-file .env -f deploy/onlyoffice/compose.yaml cp /absolute/path/to/fonts/. documents:/usr/share/fonts/truetype/custom/
docker compose --env-file .env -f deploy/onlyoffice/compose.yaml exec -T documents documentserver-generate-allfonts
```

Version 10 uses `documentserver-generate-allfonts` without the older `.sh`
suffix. Then reopen the document. The official [font installation guide]
explains the supported formats and how missing fonts are substituted. This
repository does not bundle font files from the user's machine or documents.

The shared secret must stay server-side. No `VITE_` secret variable is used. Do
not disable JWT to resolve a startup error: both processes need the same key,
and this Compose file enables token validation for browser, command and
callback requests. The service uses body tokens for `/command` and accepts
verified callback signatures in either the body or `Authorization` header.
See the official [signature guide] and [token transport].

## Three addresses, two listeners

| Setting | Caller | Purpose |
| --- | --- | --- |
| `ONLYOFFICE_URL` | Browser | Loads the editor JavaScript and frame. |
| `ONLYOFFICE_INTERNAL_URL` | ThoughtDAG backend | Health, force-save commands and completed DOCX downloads; defaults to `ONLYOFFICE_URL`. |
| `ONLYOFFICE_CALLBACK_BASE_URL` | Document Server | Downloads the original DOCX and posts save callbacks. |
| `ONLYOFFICE_CALLBACK_HOST` / `ONLYOFFICE_CALLBACK_PORT` | Dedicated listener | Serves only capability-scoped file and callback routes; default `127.0.0.1:3002`. |

Inside a container, `127.0.0.1` is the container itself. The supplied
`host.docker.internal` mapping and callback bind allow it to reach the host's
dedicated port 3002. Restrict that port to the document container in the host
firewall when needed. It has no application control routes and requires
unguessable file capabilities plus a valid server signature for callbacks.

Keep the main application's `HOST` unset (or `127.0.0.1`). Its process-capable
API on port 3001 does not need to be exposed to the container or the LAN. The
editor's port 8080 is published to host loopback only. `ALLOW_PRIVATE_IP_ADDRESS`
is enabled solely because this local deployment downloads from the host's
private address; metadata-address access remains disabled.

An HTTPS application needs an HTTPS browser-facing document URL. A remote or
multi-user deployment also needs application authentication, an authenticated
document store, TLS and appropriate routing. This integration's control routes
deliberately accept local application requests only; changing `HOST` is not a
remote deployment method. For other ports, update the environment and Compose
port setting consistently.

## Save, drafts and recovery

The document service first edits a session copy. It does not write directly to
the attachment's canonical file. Its [save callbacks] use status 2 for a closed
edited document and status 6 for an in-session force-save. Both produce durable
draft snapshots. A callback response of `{"error":0}` is sent only after the
downloaded DOCX has passed validation and has been written atomically.

The host's explicit save sends a [force-save command] with a unique request ID,
waits for the matching authenticated callback, then returns an immutable
snapshot. A later automatic callback cannot change those returned bytes. The
frontend commits that snapshot to the existing attachment and acknowledges its
exact SHA-256 revision. Acknowledging an older snapshot preserves any newer
draft. `forcesavetype:1`, the editor's explicit Save action, is exposed as an
explicit snapshot marker; timer and shutdown saves do not gain commit authority.

Closing or hiding the host editor does not acknowledge a draft. Reopening the
same attachment and canonical revision reuses its session. Session metadata and
DOCX revisions survive backend restarts in:

```text
<ThoughtDAG data root>/office-sessions/
```

The default source-checkout data root is `local-data/data`. `THOUGHTDAG_HOME`
can provide another root. This directory contains document content and scoped
session credentials and belongs with the application's private data. Do not
serve it as static web content or commit it to Git.

If the canonical file changed elsewhere while an editing session exists, the
service reports a conflict. It does not replace the draft or silently overwrite
the external file. The conflict recovery action retains an exportable snapshot
of the former draft and explicitly opens the current canonical file in a new
session. This scoped operation compares the previous session identity and
baseline before replacing its active slot; two concurrent recoveries cannot
both replace it. The old session remains available with its existing capability,
and a late final callback can only update that old session. It cannot change
the newly opened document. An initial open conflict also returns the scoped
capability needed to export the existing draft or perform this explicit action.
Read-only sessions use separate document keys and have no save authority.

Default resource limits are 64 MiB per compressed DOCX, 2 GiB of retained
snapshots, and 256 sessions. Optional server settings are:

```dotenv
ONLYOFFICE_MAX_FILE_MB=64
ONLYOFFICE_DRAFT_QUOTA_MB=2048
ONLYOFFICE_MAX_SESSIONS=256
ONLYOFFICE_CLEAN_RETENTION_DAYS=30
```

Expired sessions are removed only when closed and fully acknowledged. Dirty
drafts are not automatically deleted to make space; a full store returns a
storage error while keeping previous snapshots. Preserve or export drafts before
administrative cleanup. Save callbacks also reject non-DOCX responses,
oversized XML parts, unauthenticated requests, unconfigured download origins,
redirects and stale document keys.

## Verify

```sh
npm run test:office-documents
npm run test:office-documents-ui
node scripts/test-office-runtime-config.mjs
```

The first test uses real HTTP and filesystem persistence with a controlled
document service. It checks signed configuration, capabilities, callback
validation, save acknowledgement, immutable snapshots, read-only separation,
restart recovery, conflicts, errors, quotas and clean-session expiration. The
browser contract test checks the application's frame lifecycle and save flow.
These tests do not establish the external engine's layout or equation behavior.

The real-service browser test must run with a live document server. Its runner
creates an independent DOCX formula fixture, drives the actual editor and
inspects the returned DOCX. Use the environment documented by
`scripts/test-office-document-real-ui.mjs`; a passed real-service run and its
artifacts are the evidence for that exact image. Private, document-specific
acceptance is separate from these synthetic CI fixtures and must check the
document's equations, fonts, numbering and page layout. Do not infer full
desktop Word parity from the integration tests.

Functional checks use real keyboard and pointer events without intercepting
native resources or modifying the SDK. Table checks first resize by ordinary
edge dragging, then restore the width with the native Alt precision gesture;
ordinary dragging snaps to a 2.5 mm grid. A standalone DocsAPI page using the
same official service provides a control for capability differences. Behavior
that also fails there is recorded as an upstream limitation, not a supported
feature. Frame geometry, focus, file preservation and save/callback failures
remain integration failures.

The basic equation/save scenario and the denominator/table scenario each start
in a fresh application browser context and still exercise the complete
ThoughtDAG UI and real service. The [observed second-document startup failure](https://github.com/linerrrrrrr/thoughtdag/actions/runs/48151903666)
remains a failed run. Isolated functional results do not establish reliable
startup of multiple native editors on one page or excuse unknown startup errors.

A separate DocsAPI browser context diagnoses startup causality by delaying only
the original `BaseView.js` request, without rewriting its response. This
deliberately changes timing and disables HTTP caching; it does not establish a
normal-network functional pass. If the product encounters the same independently
attributed error before the native editor is ready, the report retains the
original failure and permits one recovery through the existing Retry connection
button. Unknown errors, errors after readiness or editing, new errors on retry,
or an unsuccessful retry still fail acceptance. These rules describe the test
design; passing results require the actual run and its artifacts.

```sh
npm run test:office-preview-real
npm run test:office-documents-real
```

The conversion test runs without a browser against the same live service. It
converts a DOCX containing a native fraction, tables and highlighting, parses
the returned PDF, and verifies exact revision binding, cache reuse and unchanged
source/save authority. Its artifacts are in `local-tests/office-document-preview-real/`.
Visual layout still requires the browser and original-document checks above.

Before stopping or upgrading an active document server, complete explicit
saves. The official [Docker setup] also documents
`documentserver-prepare4shutdown` for draining editing sessions. Retain the
service cache and ThoughtDAG draft directory until recovery has been verified.

## Distribution

An exe can embed the editor UI while a separate service performs document
conversion and saves. The current integration follows that model. The official
[DocEditor API] creates an iframe served by Document Server; copying `api.js`
into the desktop bundle does not make the engine work offline.

Other open-source projects use both approaches:

| Project | How it handles deployment and saving |
| --- | --- |
| [Nextcloud connector] | A connector manages files and callbacks while a separately deployed Document Server provides editing; both services must reach each other. |
| [Seafile integration] | Runs Document Server alongside Seafile with Compose, or on another reachable machine. |
| [Nextcloud Community Documentserver] | Packages a simplified service for home use. Its documented platform is x86-64 Linux/glibc, with lower scalability than the full service; it is not a Windows embedding library. |
| [ONLYOFFICE Desktop Editors] | Supplies the native editor and converter used in the Windows x64 local mode. |

The Windows x64 build stages a pinned desktop runtime. Clean offline
installation and redistribution review remain outstanding. [Document Builder]
provides conversion and preview automation without an interactive editor.

Review the applicable [license and editions], attribution, source distribution,
font rights and branding before shipping any bundled components. The
[Developer edition] is another official integration option.

[integration architecture]: https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works/
[Docker setup]: https://github.com/ONLYOFFICE/Docker-DocumentServer
[Docker tags]: https://hub.docker.com/r/onlyoffice/documentserver/tags
[font installation guide]: https://helpcenter.onlyoffice.com/docs/configuration/community/docker/install-fonts
[signature guide]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/
[token transport]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/request/token-in-body/
[save callbacks]: https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/
[force-save command]: https://api.onlyoffice.com/docs/docs-api/additional-api/command-service/forcesave/
[license and editions]: https://github.com/ONLYOFFICE/DocumentServer#onlyoffice-docs-editions
[DocEditor API]: https://api.onlyoffice.com/docs/docs-api/usage-api/doceditor/
[Nextcloud connector]: https://github.com/ONLYOFFICE/onlyoffice-nextcloud
[Seafile integration]: https://manual.seafile.com/latest/extension/only_office/
[Nextcloud Community Documentserver]: https://github.com/nextcloud/documentserver_community
[ONLYOFFICE Desktop Editors]: https://github.com/ONLYOFFICE/DesktopEditors
[Document Builder]: https://api.onlyoffice.com/docs/document-builder/get-started/overview/
[Developer edition]: https://www.onlyoffice.com/for-developers
