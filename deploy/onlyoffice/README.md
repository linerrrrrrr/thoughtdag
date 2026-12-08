# Local DOCX document service

This configuration embeds the complete ONLYOFFICE Docs document editor in
ThoughtDAG. Its own document engine owns text, equations, pagination, caret,
keyboard commands and undo. The integration does not translate an existing
equation into HTML, MathML or LaTeX before opening it. Source and saved files
remain DOCX packages.

The Compose file is a local development deployment. The document service is a
separate process; adding an npm package alone does not provide its conversion,
collaboration and save services. See the official [integration architecture],
[Docker setup] and [Docker tags]. The default local image is
`thoughtdag-onlyoffice:10.0.0.169-cursor1`. It adds a source-built Word SDK to
the fixed upstream `onlyoffice/documentserver:10.0.0.1` image. The source patch
addresses UnicodeMath autocorrection at a caret with existing equation content
to its right. Its implementation and build inputs are retained in this
directory; validation must use the exact resulting image.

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
docker compose --env-file .env -f deploy/onlyoffice/compose.yaml up -d --build --wait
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

The first build downloads the fixed SDK source and installs Git in a disposable
build stage. It needs access to GitHub and the base image's Ubuntu package
repositories. The build context is only `deploy/onlyoffice`; application data,
credentials and `node_modules` are outside that context. Compose uses a local
image tag and does not pull an unrelated image under that tag.

Open an existing DOCX attachment in the document reader, or double-click its
canvas document surface to enter the embedded editor. Equations are edited in
the document engine's own equation region. The host's save command waits for a
completed DOCX callback, then commits the returned file through the existing
attachment storage pipeline. The editor's explicit Save action is also tracked
separately from automatic draft callbacks.

`VITE_DOCX_ENGINE` selects the document engine at frontend build/start time;
restart the Vite process (or rebuild the production bundle) after changing it.
Without that opt-in, existing installations keep their current editor.

The shared secret must stay server-side. No `VITE_` secret variable is used. Do
not disable JWT to resolve a startup error: both processes need the same key,
and this Compose file enables token validation for browser, command and
callback requests. The service uses body tokens for `/command` and accepts
verified callback signatures in either the body or `Authorization` header.
See the official [signature guide] and [token transport].

## Source-built Word SDK

The build pins both upstream inputs:

| Input | Fixed value |
| --- | --- |
| Document Server image | `onlyoffice/documentserver:10.0.0.1@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3` |
| SDK source | `ONLYOFFICE/sdkjs` commit `3679e0375a758d7dc59d31337a45461be3525ed8`, tag `v10.0.0.169` |
| Reviewed change | `patches/math-autocorrect-cursor.patch` |
| Official build entry point | `python3 build/build.py --product word` |

The matching [SDK build instructions] and [SDK build script] support building
only the Word product. This version concatenates its source files; the
`sdk-all-min.js` filename does not mean this public build minifies its output.
The helper uses the image's Python, and installs no JavaScript compiler or C++
toolchain. The upstream [JavaScript build orchestration] calls this same Python
entry point.

`build-sdk.py` verifies the fetched commit, builds an unmodified baseline,
checks and applies the source patch with Git, then rebuilds the paired
`sdk-all-min.js` and `sdk-all.js` files. It preserves version `10.0.0`, build
`169` and the upstream copyright header. Both matching `.gz` files are rebuilt
with deterministic gzip headers. The final layer copies only the paired Word
bundles, their compressed forms and source/provenance files into the SDK's
Word directory. The document services, converter binaries, fonts and entrypoint
come from the fixed base image.

Build the same image directly for CI:

```sh
docker build --tag thoughtdag-onlyoffice:10.0.0.169-cursor1 deploy/onlyoffice
```

The builder output is `/build/output/word/`. The final image keeps a complete
archive of the patched SDK's tracked source, its `LICENSE`, the exact patch,
this Docker recipe and offline Python rebuild instructions. With the default
local address, the corresponding source and provenance are available at:

- `http://127.0.0.1:8080/sdkjs/word/thoughtdag-sdkjs-source.tar.gz`
- `http://127.0.0.1:8080/sdkjs/word/thoughtdag-sdkjs-provenance.json`
- `http://127.0.0.1:8080/sdkjs/word/thoughtdag-sdkjs-LICENSE.txt`

The provenance records the upstream commit, patched Git tree, patch hash,
recipe hashes, Python/Git versions, unpatched bundle hashes and installed
artifact/source hashes. It has no document content or application credentials.
The same files can be extracted from
`/var/www/onlyoffice/documentserver/sdkjs/word/` using `docker cp`.

This is a public-source SDK build, not a claim of byte-for-byte equivalence to
the vendor's packaged JavaScript. Packaging may include branding or addon
differences. The paired SDK files also participate in document conversion, so
real-service acceptance must cover opening, caret movement, shortcut expansion,
Undo, saving and reopening the resulting DOCX. After changing images at the
same address, reload the editor with a fresh browser cache so an older SDK
cannot be reused under the unchanged upstream version URL.

### Compare with the unmodified upstream image

For an explicit comparison, first finish active saves. Pull the exact original
image:

```sh
docker pull onlyoffice/documentserver:10.0.0.1@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3
```

Set `ONLYOFFICE_IMAGE` in `.env` to that full image reference, then run without
building:

```sh
docker compose --env-file .env -f deploy/onlyoffice/compose.yaml up -d --no-build --wait
```

The original image does not contain this source patch. Remove the
`ONLYOFFICE_IMAGE` override and use `up -d --build --wait` to return to the local
patched image. Use a fresh browser context for each comparison.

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
artifacts are the evidence for that exact image. A user's original DOCX is still
needed to validate its particular equations, fonts, numbering and page layout.
Do not infer full desktop Word parity from the integration tests.

```sh
npm run test:office-documents-real
```

Before stopping or upgrading an active document server, complete explicit
saves. The official [Docker setup] also documents
`documentserver-prepare4shutdown` for draining editing sessions. Retain the
service cache and ThoughtDAG draft directory until recovery has been verified.

## Distribution

This recipe locally builds a derived document-server image and changes upstream
SDK source. The repository does not publish a prebuilt image. The full patched
SDK source and its upstream [SDK license] are retained in the image as described
above; keep that corresponding source available with any distribution or
deployment of the modified SDK. Existing copyright and license notices are
preserved. The base image's original notices and [license and editions] also
remain applicable; ThoughtDAG's own license does not replace them.

[integration architecture]: https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works/
[Docker setup]: https://github.com/ONLYOFFICE/Docker-DocumentServer
[Docker tags]: https://hub.docker.com/r/onlyoffice/documentserver/tags
[signature guide]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/
[token transport]: https://api.onlyoffice.com/docs/docs-api/additional-api/signature/request/token-in-body/
[save callbacks]: https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/
[force-save command]: https://api.onlyoffice.com/docs/docs-api/additional-api/command-service/forcesave/
[license and editions]: https://github.com/ONLYOFFICE/DocumentServer#onlyoffice-docs-editions
[SDK build instructions]: https://github.com/ONLYOFFICE/sdkjs/blob/3679e0375a758d7dc59d31337a45461be3525ed8/build/Readme.md
[SDK build script]: https://github.com/ONLYOFFICE/sdkjs/blob/3679e0375a758d7dc59d31337a45461be3525ed8/build/build.py
[SDK license]: https://github.com/ONLYOFFICE/sdkjs/blob/3679e0375a758d7dc59d31337a45461be3525ed8/LICENSE
[JavaScript build orchestration]: https://github.com/ONLYOFFICE/build_tools/blob/3d60b4cc5a9c776a35e7c28fb5ddb73b24960725/scripts/build_js.py
