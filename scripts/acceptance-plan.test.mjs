// This suite must run on a fresh checkout before dependency installation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planChecks, sharedServer, uniqueChecks } from './acceptance-plan.mjs';

const enabled = plan => Object.keys(plan.jobs).filter(key => plan.jobs[key]);
const gates = path => planChecks([path]).checks.filter(check => check.endsWith('-gate'));
const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts;

test('empty changes and prose skip application checks, design tokens keep their own contract', () => {
  for (const paths of [[], ['README.md', 'docs/reference/interaction-contract.md', 'CONTRIBUTING.md']]) {
    assert.deepEqual(planChecks(paths).checks, []);
    assert.deepEqual(enabled(planChecks(paths)), []);
  }
  assert.deepEqual(planChecks(['DESIGN.md']).checks, ['test:design']);
});

test('coverage follows core changes and can validate its reference pages without application jobs', () => {
  for (const ci of [false, true]) {
    for (const file of ['docs/reference/rule-coverage.md', 'docs/reference/design-acceptance.md']) {
      const plan = planChecks([file], { ci });
      assert.deepEqual(plan.checks, ['rules:check']);
      assert.deepEqual(enabled(plan), []);
    }
    const component = planChecks(['src/components/ui/Button.tsx'], { ci }).checks;
    assert.ok(component.includes('rules:check') && !component.includes('test:rules'));
    for (const file of ['scripts/rule-coverage.mjs', 'scripts/rule-coverage.data.mjs', 'scripts/rule-coverage.test.mjs',
      'scripts/rule-coverage.html', 'package.json']) {
      const checks = planChecks([file], { ci }).checks;
      assert.ok(checks.includes('rules:check') && checks.includes('test:rules'), file);
    }
  }
});

test('visual changes run real product and catalog samples, with separate host checks', () => {
  for (const ci of [false, true]) {
    const checks = name => planChecks([name], { ci }).checks;
    const surface = checks('src/components/ui/ConfirmDialog.tsx');
    for (const key of ['rules:check', 'test:visual-catalog', 'test:visual-states-ui']) assert.ok(surface.includes(key), key);
    assert.ok(!surface.includes('test:canvas-html-dark'));
    assert.ok(checks('runtime/status-pages/authorized.html').includes('test:visual-hosts'));
    assert.ok(checks('src/lib/canvas-html-viewer.js').includes('test:canvas-html-dark'));
    for (const source of ['src/index.css', 'scripts/check-visual-states.mjs', 'scripts/visual-states.data.mjs']) {
      for (const key of ['test:design-ui', 'test:visual-states-ui', 'test:visual-catalog',
        'test:visual-hosts', 'test-canvas-html-ui.mjs', 'test:canvas-html-dark']) {
        assert.ok(checks(source).includes(key), source + ' → ' + key);
      }
    }
    assert.ok(checks('scripts/visual-states.data.mjs').includes('test:visual'));
  }
  assert.ok(sharedServer.has('test:visual-states-ui'));
  assert.ok(!sharedServer.has('test:visual-catalog'));
  assert.deepEqual(uniqueChecks(['rules:check', 'visual:check']), ['rules:check']);
});

test('shared editing, toolbar and scale regressions use the isolated browser server', () => {
  const editing = ['test-layer-dismiss-ui.mjs', 'test-edit-dismiss-ui.mjs', 'test-inline-fields-ui.mjs'];
  const toolbar = 'test-toolbar-states-ui.mjs', scale = 'test-ui-scale-ui.mjs';
  const targets = [...editing, toolbar, scale];
  for (const check of targets) assert.ok(sharedServer.has(check), check);
  for (const ci of [false, true]) {
    const selected = (...paths) => planChecks(paths, { ci }).checks.filter(check => targets.includes(check));
    for (const hook of ['use-dismissable-layer', 'use-inline-edit-dismiss', 'use-session-draft']) {
      assert.deepEqual(selected('src/lib/' + hook + '.ts'), editing);
    }
    for (const check of targets) assert.deepEqual(selected('scripts/' + check), [check]);
    assert.deepEqual(selected('src/lib/use-canvas-tool-card.ts'), [toolbar]);
    assert.deepEqual(selected('src/lib/ui-scale.ts'), [scale]);
    assert.deepEqual(selected('src/App.tsx', 'src/index.css'), [toolbar, scale]);
    assert.deepEqual(selected('src/components/ui/ConfirmDialog.tsx'), editing.slice(0, 2));
    assert.deepEqual(selected('src/components/ProjectSwitcher.tsx'), [editing[2]]);
    assert.deepEqual(selected('src/components/ui/Button.tsx'), []);
  }
});

test('layout, streaming, queue and Agent rules match their owners and keep standalone fixtures', () => {
  for (const [check, files] of [
    ['test:layout', ['src/lib/layout.ts', 'scripts/test-layout.mjs']],
    ['test-canvas-layout.mjs', ['src/lib/canvas-layout.ts', 'src/lib/layout-engine.ts', 'scripts/test-canvas-layout.mjs']],
    ['test:answer-stream-ui', ['src/components/Markdown.tsx', 'src/lib/use-stream-follow.ts', 'src/store/streaming.ts', 'scripts/test-answer-stream-ui.mjs']],
    ['test:prompt-queue', ['src/components/prompt-queue/PromptQueueRow.tsx', 'src/lib/prompt-queue/model.ts', 'src/store/prompt-queues.ts',
      'runtime/agents/guidance.cjs', 'scripts/test-prompt-queue-runtime.mjs', 'scripts/test-prompt-queue-ui.mjs']],
    ['test:agent-rules', ['src/components/AgentRulesFile.tsx', 'src/lib/agents/canvas-rules.ts', 'scripts/test-agent-rules-ui.mjs']],
  ]) {
    assert.ok(!sharedServer.has(check));
    for (const ci of [false, true]) {
      for (const file of files) assert.ok(planChecks([file], { ci }).checks.includes(check), file);
      assert.equal(planChecks(files, { ci }).checks.filter(name => name === check).length, 1);
      assert.ok(!planChecks(['src/components/ui/Button.tsx'], { ci }).checks.includes(check));
    }
  }
});

test('connection gestures run for both ends, the editor, and the stored graph', () => {
  for (const path of ['src/App.tsx', 'src/components/ContentNode.tsx', 'src/components/NodeConnectionHandles.tsx',
    'src/lib/edge-edit.ts', 'src/lib/graph.ts', 'src/lib/mind-map.ts', 'src/store/slices/nodes.ts',
    'scripts/test-connection-pairs-ui.mjs']) {
    assert.ok(planChecks([path]).checks.includes('test-connection-pairs-ui.mjs'), path);
  }
});

test('routing controls, previews and automatic ports exercise the live settings contract on the shared host', () => {
  const suite = 'test-edge-routing-settings-ui.mjs';
  assert.ok(sharedServer.has(suite));
  for (const path of ['src/components/EdgeRoutingControls.tsx', 'src/components/EdgeCurvePreview.tsx',
    'src/components/EdgeAvoidancePreview.tsx', 'src/components/ui/WorkspaceSettings.css',
    'src/lib/edge-routing-examples.ts', 'src/lib/edge-routing-preferences.ts', 'src/lib/edge-path-geometry.ts',
    'src/lib/edge-port-selection.ts', 'src/lib/edge-anchors.ts', 'scripts/' + suite]) {
    for (const ci of [false, true]) assert.ok(planChecks([path], { ci }).checks.includes(suite), path);
  }
  assert.ok(!planChecks(['src/components/EdgeInspectorControls.tsx']).checks.includes(suite));
  const consumers = planChecks(['scripts/fixtures/edge-path-assertions.mjs']).checks;
  assert.ok(consumers.includes(suite) && consumers.includes('test-canvas-connections-ui.mjs'));
});

test('an ordinary UI change retains the core without Office, benchmarks or multi-OS rendering', () => {
  const plan = planChecks(['.\\src\\components\\ui\\Button.tsx']);
  assert.deepEqual(enabled(plan), ['core']);
  for (const check of ['build', 'lint', 'smoke', 'test-browser-storage.mjs', 'test:undo', 'test:backup', 'test-node-deletion.mjs',
    'test:turn-context', 'test-node-geometry.mjs', 'test-question-draft-surfaces-ui.mjs', 'test:layout-visibility']) {
    assert.ok(plan.checks.includes(check), check);
  }
  assert.deepEqual(gates('src/components/ui/Button.tsx'), []);
  assert.deepEqual(gates('src/design-system/settings-spacing.json'), []);
});

test('a shared browser fixture change covers its clients without duplicating dedicated CI hosts', () => {
  const paths = ['scripts/fixtures/browser-checks.mjs'];
  const local = planChecks(paths);
  const ci = planChecks(paths, { ci: true });
  assert.deepEqual(enabled(ci), ['core']);
  for (const name of sharedServer) {
    assert.equal(local.checks.filter(check => check === name).length, 1, name);
    if (!name.endsWith('.mjs')) assert.match(scripts[name], /^node scripts\/[\w-]+\.mjs$/);
  }
  assert.ok(ci.checks.includes('test:design-ui') && ci.checks.includes('test-selection-properties-ui.mjs'));
  assert.ok(!ci.checks.includes('test:file-links-ui') && !ci.checks.includes('test-document-viewport-ui.mjs'));
});

test('each negative gate follows its checker and shared gate wiring covers all four', () => {
  assert.deepEqual(gates('scripts/check-typography-render.mjs'), ['test:typography-gate']);
  assert.deepEqual(gates('scripts/check-cursors.mjs'), ['test:cursor-gate']);
  assert.deepEqual(gates('scripts/check-spacing-sources.mjs'), ['test:spacing-gate']);
  assert.deepEqual(gates('scripts/test-page-hierarchy-gate.mjs'), ['test:hierarchy-gate']);
  assert.equal(gates('scripts/design-registry-vite.ts').length, 4);
  assert.equal(gates('vite.config.ts').length, 4);
  assert.match(scripts.prebuild, /test-property-detail-contract/);
  assert.doesNotMatch(scripts.prebuild, /check-(?:typography|cursors|settings-spacing|page-hierarchy)/);
});

test('service, library, document, rendering and performance jobs have distinct boundaries', () => {
  for (const [path, jobs] of [
    ['runtime/local-files.cjs', ['core', 'localFiles']],
    ['src/lib/attachment-actions.ts', ['core']],
    ['src/components/CanvasLibrary.tsx', ['core', 'library']],
    ['runtime/office-paths.cjs', ['core', 'office']],
    ['src/components/PdfDocument.tsx', ['core', 'documents']],
    ['src/lib/canvas-document-culling.ts', ['core', 'documents', 'parity', 'performance']],
    ['src/lib/node-geometry.ts', ['core', 'documents', 'parity', 'performance']],
    ['scripts/measure-canvas-pan-edit.mjs', ['core', 'performance']],
    ['workbench/examples/content.tsx', ['core', 'parity']],
    ['scripts/test-desktop-startup.mjs', ['core', 'parity']],
    ['ThoughtDAG.cmd', ['parity']],
  ]) assert.deepEqual(enabled(planChecks([path])), jobs, path);
  for (const path of ['src/App.tsx', 'src/index.css', 'src/components/ThoughtNode.tsx', 'src/lib/use-canvas-viewport-styles.ts']) {
    assert.ok(planChecks([path]).jobs.performance, path);
  }
});

test('changed feature surfaces run their interaction checks', () => {
  for (const [file, check] of [
    ['src/components/HtmlAppPreview.tsx', 'test-html-report-ui.mjs'],
    ['src/components/AttachmentMenu.tsx', 'test-attachment-menu-ui.mjs'],
    ['src/lib/node-execution.ts', 'test-question-revision-execution-ui.mjs'],
    ['src/lib/use-node-selection-click.ts', 'test-selection-region-ui.mjs'],
    ['src/components/SelectionSpringPad.tsx', 'test-selection-properties-ui.mjs'],
    ['src/components/ThoughtNode.tsx', 'test-node-height-interactions-ui.mjs'],
    ['src/components/NodeResizeControls.tsx', 'test-node-height-interactions-ui.mjs'],
    ['src/design-system/StyleGuide.tsx', 'test:design-ui'],
    ['src/components/ui/GlobalTooltip.tsx', 'test-tooltip-ui.mjs'],
    ['src/components/CanvasCreationMenu.tsx', 'test-canvas-creation-ui.mjs'],
    ['src/components/SideChat.tsx', 'test-side-chat-ui.mjs'],
    ['src/components/NodeChatButton.tsx', 'test-side-chat-ui.mjs'],
    ['src/components/SideChatMarks.tsx', 'test-side-chat-ui.mjs'],
    ['src/lib/side-chat-anchors.ts', 'test-side-chat-ui.mjs'],
    ['src/lib/side-chat-marks.ts', 'test-side-chat-ui.mjs'],
    ['src/components/ui/SideChatSettings.tsx', 'test-side-chat-ui.mjs'],
    ['src/lib/side-chat-selection.ts', 'test-side-chat-ui.mjs'],
    ['src/store/side-chats.ts', 'test-side-chat-ui.mjs'],
    ['src/components/ui/CodeSettings.tsx', 'test-canvas-creation-ui.mjs'],
  ]) assert.ok(planChecks([file]).checks.includes(check), file);
});

test('combined suites replace their children only when the parent was selected', () => {
  const families = {
    'test:explicit-context': ['test:turn-context'],
    'test:node-display:ui': ['test:property-detail:ui', 'test:canvas-type-ui', 'test:spacing-ui'],
    'test:runnable-nodes': ['test:node-run-service', 'test:jupyter-runtime', 'test:runnable-preview',
      'test:runnable-observer', 'test:runnable-workspace'],
    'test:office-documents': ['test-office-highlight-index.mjs'],
    'test:node-deletion': ['test-node-deletion.mjs'],
    build: ['test:property-detail', 'cursor:check', 'spacing:check', 'typography:check', 'hierarchy:check'],
  };
  for (const [parent, children] of Object.entries(families)) {
    assert.deepEqual(uniqueChecks([...children, parent, parent]), [parent]);
    assert.deepEqual(uniqueChecks(children), children);
  }
  const checks = planChecks(['runtime/node-run-service.cjs']).checks;
  assert.ok(checks.includes('test:node-run-service'));
  assert.ok(!checks.includes('test:runnable-nodes'));
  const combined = planChecks(['src/components/ContentNode.tsx']).checks;
  assert.ok(combined.includes('test:office-documents'));
  assert.ok(!combined.includes('test-office-highlight-index.mjs'));
});

test('all targets resolve and the CI matrix owns its own standalone suites', () => {
  const local = planChecks([], { all: true });
  const ci = planChecks([], { all: true, ci: true });
  assert.deepEqual(ci.jobs, local.jobs);
  assert.ok(Object.values(ci.jobs).every(Boolean));
  assert.equal(local.checks.length, new Set(local.checks).size);
  for (const check of local.checks) {
    assert.ok(Object.hasOwn(scripts, check) || existsSync(new URL(check, import.meta.url)), check);
  }
  for (const name of ['test:local-files', 'test:library-geometry', 'test:canvas-motion', 'perf:canvas', 'test:office-documents']) {
    assert.ok(local.checks.includes(name) && !ci.checks.includes(name), name);
  }
  assert.ok(!ci.checks.includes('test:acceptance'));
});

test('Git selection accounts for both sides of renames, local edits, new files and missing CI history', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'thoughtdag-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runner = fileURLToPath(new URL('./run-acceptance.mjs', import.meta.url));
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
  git('init', '-q');
  mkdirSync(join(cwd, 'runtime'));
  mkdirSync(join(cwd, 'src/components'), { recursive: true });
  writeFileSync(join(cwd, 'runtime/local-files.cjs'), 'before');
  writeFileSync(join(cwd, 'src/components/CanvasLibrary.tsx'), 'before');
  git('add', '-A');
  commit();
  const before = git('rev-parse', 'HEAD');
  renameSync(join(cwd, 'runtime/local-files.cjs'), join(cwd, 'runtime/office-paths.cjs'));
  git('add', '-A');
  writeFileSync(join(cwd, 'src/components/CanvasLibrary.tsx'), 'after');
  writeFileSync(join(cwd, 'src/components/ThoughtNode 新.tsx'), 'new');
  const output = execFileSync(process.execPath, [runner, '--plan'], { cwd, encoding: 'utf8' });
  assert.match(output, /CI groups: core, library, localFiles, documents, office, parity, performance/);
  commit();
  const env = { ...process.env, GITHUB_OUTPUT: join(cwd, 'output'), GITHUB_EVENT_PATH: join(cwd, 'event.json') };
  function github(event) {
    writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    writeFileSync(env.GITHUB_OUTPUT, '');
    execFileSync(process.execPath, [runner, '--github'], { cwd, env });
    return JSON.parse(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().slice('plan='.length));
  }
  for (const event of [{ before }, { pull_request: { base: { sha: before } } }]) {
    assert.deepEqual(enabled(github(event)), ['core', 'localFiles', 'office']);
  }
  assert.equal(github({ before: git('rev-parse', 'HEAD') }).runChecks, false);
  for (const event of [{}, { before: '0'.repeat(40) }, { before: '1'.repeat(40) }]) {
    assert.ok(Object.values(github(event).jobs).every(Boolean));
  }
});
