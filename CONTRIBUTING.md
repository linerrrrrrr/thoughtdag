# Contributing to ThoughtDAG

[中文](./CONTRIBUTING_ZH.md)

Thank you for helping improve ThoughtDAG. Contributions are welcome when they make context more visible, editable, reliable, or useful without taking control away from the user.

## Before you start

For a small bug fix, documentation correction, translation, or focused test, feel free to open a pull request directly.

Please open an issue before implementing a significant change, especially one that affects:

- how graph paths become model context;
- node, edge, backup, or migration formats;
- privacy, security, model connections, or network behavior;
- major interaction patterns or canvas semantics;
- licensing, collaboration, accounts, or paid-service boundaries.

Early discussion avoids duplicate work and confirms that the proposed behavior fits the product direction. An issue discussion is not a promise that a pull request will be merged.

## Development setup

```bash
npm install
npm run dev:vite-server   # Vite on :5173 and the LLM proxy on :3001
```

Set `PORT` to change the proxy port. The frontend follows it unless you set `VITE_API_BASE`. To choose the frontend port, run `npm run dev:vite-server -- --port 5180 --strictPort`. You can also run each service separately with `npm run dev` and `npm run server`.

To avoid accidentally leaving new files out of a commit, run `npm run hooks:install` once in each clone. The hook reports untracked files that are not ignored and asks you to stage or ignore them before committing; it never stages files for you. Review `git status --short --untracked-files=all`, then use `git add` for the files you intend to commit. Local data and secrets should stay ignored. For an intentional partial commit, set `THOUGHTDAG_ALLOW_UNTRACKED=1` for that commit only. The installer preserves existing custom hooks instead of replacing them.

### Select checks for a change

When adding a feature, workbench entry or standalone page, update the [rule coverage matrix](docs/reference/rule-coverage.md). Use `npm run rules:check` to find missing entries and `npm run rules:report` to inspect each feature, component and check.

Preview the plan, then run it. Both commands include staged, unstaged and untracked files relative to `HEAD`, excluding ignored files. Use a base revision to include commits.

```bash
npm run check:plan
npm run check:changed
npm run check:plan -- --base origin/main
npm run check:changed -- --base origin/main
```

To supply paths directly, list them after `--`. Git detection includes both sides of renames. Use `--all` for all planned local checks. Browser checks and standalone `npm run smoke` use isolated storage. Set `CHROME_PATH` to select Chromium.

For tests on the shared browser server, the planner follows direct and transitive `.mjs` imports under `scripts/fixtures/` with literal relative paths. Register computed paths, custom servers and standalone command inputs in `scripts/acceptance-plan.mjs` and verify the local and CI plans.

Prose changes skip application checks. Changes to `DESIGN.md` verify static bindings, both themes in a browser and visible spacing. Product changes keep lint, the production build, storage, backup, undo, deletion, context, geometry and drafts. The build validates typography, cursors, settings spacing, page hierarchy and control structure. Only changes to a checker or its integration run the corresponding missing-registration tests.

The [planner](scripts/acceptance-plan.mjs) adds affected suites, removes checks already included by a suite and preserves different storage backends and host environments. Test rule changes with `npm run test:acceptance`. GitHub selects library, local file and cross-platform rendering checks on pull requests and main pushes. Document and Office integration run on relevant pull requests and manual dispatch. Affected pull requests retain the 21-run comparison of canvas panning and return to editing against the base. Manual Acceptance runs select every feature group. Desktop releases always check rendering across hosts.

Local canvas performance checks record a new sample. Compare it with a baseline from the same environment before drawing conclusions. If a check cannot be run or has an unrelated pre-existing failure, explain that clearly in the pull request.

### Desktop from source

With Node.js and npm installed, double-click `ThoughtDAG.cmd` in a trusted Windows checkout or run `npm run desktop` on any platform. Existing shortcuts to the same desktop app still work. Initial installation of the desktop runtime reports progress in the terminal. The window shows the current startup stage and elapsed time.

Daily launches verify the prepared files and their compatibility with the local service, desktop bridge, dependencies and build environment. Frontend source edits alone leave the last successful build in use. First use, missing or damaged files and incompatible runtime changes trigger preparation automatically. Upgrading from an older checkout may require one full build.

After pulling changes or when ready to use local edits, quit the app completely, including the tray, and run `npm run desktop:prepare` from the repository root. This checks desktop and root dependencies and prepares the current source without opening a window. Restart after it succeeds. Compilation failures preserve the previous build, which remains usable with a compatible runtime. Use `npm run dev:vite-server` for live editing.

### Check rendering across hosts

Run `npm run storybook` and edit the product component, stylesheet or desktop status page. The open specimen updates automatically. The workbench syncs its catalog on startup, during development and when building. Newly discovered public components have a source card with a link to the product page until a dedicated specimen is available.

In the local workbench, open **Canvas files** from the full canvas or its component card to organize sample documents and open their directory in the system file manager. The examples keep separate sample data. The panel shows each path. New named folders appear under `local-data/storybook/Canvas Files/`. A static host needs a local file service for disk operations.

Run `npm run test:storybook-page` to check both entry points. The test defaults to port 6007. If you started the workbench with `npm run storybook`, set `STORYBOOK_URL` to the address it printed, normally `http://127.0.0.1:6006`.

Product nodes at the same revision, data, theme, viewport, typography settings and camera zoom should agree in layout, color and geometry. The workbench inspector and native window decorations have their own controls. Product styles enter through `src/index.css` and canvas examples share the application's viewport and typography logic.

Install the desktop dependencies with `npm ci --prefix desktop`. Start `npm run storybook`, `npm run dev` and `npm run preview` from the same checkout. Run `npm run test:render-parity` to compare a read-only fixture across those three hosts and an isolated Electron renderer launched by the test. Set `STORYBOOK_URL`, `APP_URL` and `PREVIEW_URL` for custom ports. On headless Linux use `xvfb-run -a npm run test:render-parity`.

The default web preview and the desktop renderer in the comparison test check all build inputs and outputs on startup and rebuild when stale. Custom preview directories are verified against their build mode and base path. Desktop packages copy the current build manifest. The comparison runs on affected pull requests and pushes to main, on manual Acceptance runs and before a desktop release.

### Validate an optimization

Describe the user action you expect to improve and the next step that might absorb the cost. For canvas panning, `npm run perf:canvas` measures both frame intervals and how long it takes to resume typing after returning to a node. It also checks the draft and keyboard focus. Compare revisions on the same machine with the same fixture, and keep an accepted baseline across changes so that gradual slowdowns are visible. [Optimization checks](./docs/reference/optimization-checks.md)

## Pull request guidelines

- Keep each pull request focused on one problem.
- Explain the user-visible behavior and why the change is needed.
- Include screenshots or a short recording for interaction or visual changes.
- Add or update tests when behavior changes.
- Preserve existing data and backup compatibility, or document the migration.
- Update both English and Chinese UI copy when applicable.
- Do not add promotional third-party brand names to generic UI copy.
- Do not include API keys, personal research material, private conversations, or generated build artifacts.

Maintainers may ask for a change to be split, revised, or discussed further before review.

## Licensing and contributor declaration

ThoughtDAG uses an **inbound = outbound** contribution policy: contributions accepted into this public repository are licensed under the same [MIT License](./LICENSE) as the repository.

By submitting a pull request, you certify that:

1. you wrote the contribution or otherwise have the right to submit it;
2. your employer or another rights holder does not prevent the submission, or you have obtained the required permission;
3. you agree that the contribution may be used, modified, distributed, sublicensed, and sold under the MIT License;
4. you have disclosed third-party code, assets, data, or other licensing restrictions associated with the contribution.

ThoughtDAG may offer official binaries, hosted services, support, or separately developed proprietary modules. Contributions accepted into this repository remain available to everyone under the MIT License.

## AI-assisted contributions

AI assistance does not transfer responsibility away from the contributor. If a substantial part of a contribution was generated or transformed by an AI system:

- disclose that use in the pull request;
- review and understand every submitted change;
- verify that it does not reproduce incompatible third-party material;
- do not submit private, confidential, or employer-owned material without permission;
- remain responsible for correctness, security, tests, and licensing.

Minor completion, formatting, or language assistance does not need a detailed tool log. The disclosure should be proportional to the contribution and useful to reviewers.

## Review principles

ThoughtDAG is a human-in-the-loop context workbench. Contributions should preserve these product principles:

- wires and explicit references must truthfully reflect model context;
- the user, not an autonomous process, controls branching, merging, and pruning;
- local-first behavior and clear privacy boundaries are defaults;
- visual structure must remain usable across semantic zoom levels;
- layouts must respect context-flow direction and keep conversation chains coherent.

Thank you for contributing thoughtfully.
