# Local DOCX document service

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
VITE_DOCX_ENGINE=onlyoffice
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

`VITE_DOCX_ENGINE` selects the document engine at frontend build/start time;
restart the Vite process (or rebuild the production bundle) after changing it.
Without that opt-in, existing installations keep their current editor.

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
npm run test:office-documents-real
```

Before stopping or upgrading an active document server, complete explicit
saves. The official [Docker setup] also documents
`documentserver-prepare4shutdown` for draining editing sessions. Retain the
service cache and ThoughtDAG draft directory until recovery has been verified.

## Distribution

This deployment file does not bundle document-server binaries or modify their
branding. The upstream Community distribution has its own [license and
editions]. Choose a distribution and integration license appropriate to the
deployment before redistributing or offering a hosted service. This file is not
a conclusion that a third-party license is interchangeable with ThoughtDAG's
license.

[integration architecture]: https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works/
[Docker setup]: https://github.com/ONLYOFFICE/Docker-DocumentServer
[Docker tags]: https://hub.docker.com/r/onlyoffice/documentserver/tags
[font installation guide]: https://helpcenter.onlyoffice.com/docs/configuration/community/docker/install-fonts
[signature guide]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/
[token transport]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/request/token-in-body/
[save callbacks]: https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/
[force-save command]: https://api.onlyoffice.com/docs/docs-api/additional-api/command-service/forcesave/
[license and editions]: https://github.com/ONLYOFFICE/DocumentServer#onlyoffice-docs-editions
