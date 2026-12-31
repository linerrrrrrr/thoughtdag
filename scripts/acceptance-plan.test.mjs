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

test('canvas adapters, guide and paragraph tools stay on the live editor acceptance path', () => {
  for (const file of ['.agents/skills/thoughtdag-canvas/references/conversations.md', 'runtime/agents/canvas-actions.mjs',
    'runtime/agents/pi-canvas.mjs', 'scripts/test-agent-canvas-transport.mjs', 'src/lib/agents/canvas-dispatch.ts']) {
    assert.ok(planChecks([file]).checks.includes('test:agent-canvas-nodes'),file);
    assert.ok(planChecks([file],{ ci:true }).jobs.localFiles,file);
  }
  for (const file of ['src/lib/agents/canvas-paragraphs.ts', 'runtime/status-pages/native-office-bridge.js']) {
    assert.ok(planChecks([file]).checks.includes('test:office-agent'),file);
  }
});

test('the local proxy uses the selected canvas origin for model and document requests', () => {
  for (const file of ['scripts/dev-vite-server.mjs', 'scripts/test-dev-vite-server.mjs', 'server.mjs', 'runtime/plan-chat.mjs']) {
    assert.ok(planChecks([file]).checks.includes('test:dev-vite-server'), file);
  }
});

test('CLI changes run targeted lint and regression checks without a browser', () => {
  for (const ci of [false, true]) {
    for (const file of ['cli/src/main.ts', 'cli/src/lib.ts', 'cli/test/why.test.mjs', 'cli/package.json']) {
      const plan = planChecks([file], { ci });
      assert.deepEqual(plan.checks, ['lint:cli', 'test:cli'], file);
      assert.deepEqual(enabled(plan), [], file);
    }
    const mixed = planChecks(['cli/src/lib.ts', 'src/App.tsx'], { ci });
    assert.ok(mixed.checks.includes('lint') && mixed.checks.includes('test:cli'));
    assert.ok(!mixed.checks.includes('lint:cli'));
    assert.deepEqual(planChecks(['cli/README.md'], { ci }).checks, []);
  }
});

test('topic exploration exercises both the isolated discussion and the live canvas', () => {
  assert.ok(sharedServer.has('test:topic-research-ui'));
  for (const file of ['src/lib/research/round.ts', 'src/lib/research/interchange.ts', 'src/lib/agents/mind-map-tools.ts',
    'scripts/fixtures/research-tools.mjs',
    'src/components/ResearchPanel.tsx', 'src/components/MindMapToolbar.tsx', 'runtime/agents/canvas-tools.cjs']) {
    for (const ci of [true, false]) {
      const { checks } = planChecks([file], { ci });
      assert.ok(checks.includes('test:topic-research'), file);
      assert.ok(checks.includes('test:topic-research-ui'), file);
    }
  }
});

test('node controls, menu anchoring and material toolbars keep their wheel coverage on both hosts', () => {
  const checks = {
    'test-node-control-zoom.mjs': ['NodeMetadataEditor.tsx', 'NodeTokenUsage.css', 'NodeContextSources.tsx', 'NodeInputRegion.css'],
    'test-node-menu-zoom.mjs': ['ui/ModelPicker.tsx', 'QuestionAttachments.css', 'QuestionComposerBar.tsx'],
    'test-material-control-zoom.mjs': ['ContentNode.tsx', 'FileAttachmentHeader.tsx', 'RunnableWorkspace.tsx',
      'DocumentAttachmentCard.tsx', 'DocumentEditPreview.tsx', 'PdfDocumentView.tsx', 'OfficeDocumentEditor.tsx',
      'ReadingTools.tsx', 'VideoMaterial.tsx'],
  };
  for (const [name, components] of Object.entries(checks)) {
    assert.ok(sharedServer.has(name), name);
    for (const path of ['src/design-system/typography-surfaces.css', 'src/design-system/typography-canvas.json',
      'src/lib/use-canvas-viewport-styles.ts', 'src/lib/canvas-function-styles.ts', 'src/components/ThoughtNode.tsx',
      'src/components/NodeOverview.css', 'src/components/NodeConnectionLayout.css', 'src/components/NodeHeaderControls.tsx',
      'src/components/NodeContextMenu.tsx', 'src/components/NodeDetailsButton.tsx', 'src/design-system/NodeMenuIcon.tsx',
      'scripts/' + name,
      ...(name === 'test-node-menu-zoom.mjs' ? [] : ['scripts/fixtures/canvas-camera.mjs', 'scripts/fixtures/canvas-wheel.mjs']),
      ...components.map(file => 'src/components/' + file)]) {
      for (const ci of [true, false]) assert.ok(planChecks([path], { ci }).checks.includes(name), path + ' missing ' + name);
    }
  }
});

test('overview copies exercise persistence and the shared magnetic gestures', () => {
  for (const file of ['src/components/ui/OverviewCanvasSettings.css', 'src/components/ui/OverviewCanvasViewer.tsx',
    'src/lib/overview-canvases.ts', 'src/lib/magnetic-sort/geometry.ts', 'src/lib/visual-frame.ts']) {
    const { checks } = planChecks([file]);
    assert.ok(checks.includes('test:overview-canvases'), file);
    assert.ok(checks.includes('test-overview-canvases-ui.mjs'), file);
  }
  assert.ok(sharedServer.has('test-overview-canvases-ui.mjs'));
});

test('demo CLI and preview changes exercise the selected checkout in a standalone browser', () => {
  for (const path of ['scripts/canvas-demo/render.mjs', 'scripts/canvas-demo/verify.mjs',
    'scripts/canvas-demo/conversation.js', 'scripts/canvas-demo/controls.js', 'scripts/canvas-demo/scrollbars.json',
    'scripts/test-canvas-demo-ui.mjs']) {
    assert.ok(planChecks([path]).checks.includes('test-canvas-demo-ui.mjs'), path);
  }
  assert.ok(!sharedServer.has('test-canvas-demo-ui.mjs'));
});

test('ruler styles keep settings, chapter navigation, anchors and offline output in sync', () => {
  for (const component of ['RulerDesignPanel', 'RulerPresetStrip', 'RulerReadingCurves']) {
    for (const ext of ['tsx', 'css']) {
      const file = 'src/components/ui/' + component + '.' + ext;
      for (const ci of [true, false]) {
        assert.ok(planChecks([file], { ci }).checks.includes('test-ruler-preview-ui.mjs'), file);
      }
    }
  }
  for (const file of ['src/lib/ruler-design.ts', 'src/lib/ruler-gradient.ts', 'src/lib/ruler-reading.ts', 'src/lib/ruler-glyph.ts', 'src/lib/ruler-ports.ts',
    'src/lib/ruler-zoom.ts', 'src/lib/overview-ruler-style.ts', 'src/components/OverviewRuler.tsx',
    'src/components/OverviewRuler.css', 'src/components/RulerSample.tsx', 'src/components/CanvasPreferences.tsx']) {
    for (const ci of [true, false]) {
      const { checks } = planChecks([file], { ci });
      for (const name of ['test-ruler-preview-ui.mjs', 'test-overview-ruler-ui.mjs', 'test-overview-ruler-navigation-ui.mjs', 'test:node-display:ui',
        'test-ruler-projection.mjs', 'test-overview-ruler.mjs',
        'test-canvas-html-ui.mjs', 'test:canvas-html-dark', 'test:structure', 'test-edge-anchors.mjs']) {
        assert.ok(checks.includes(name), file + ' missing ' + name);
      }
    }
  }
});

test('live zoom changes exercise projected ink, control labels and hit targets locally and on CI', () => {
  assert.ok(sharedServer.has('test-overview-ruler-ui.mjs'));
  for (const ci of [true, false]) {
    for (const file of ['src/lib/overview-ruler-layout.ts', 'src/lib/use-batched-node-internals.ts',
      'scripts/fixtures/overview-ruler-spacing.mjs', 'scripts/fixtures/visual-spacing.mjs', 'scripts/fixtures/png-pixels.mjs']) {
      assert.ok(planChecks([file], { ci }).checks.includes('test-overview-ruler-ui.mjs'), file);
    }
    for (const file of ['src/components/CanvasWheelZoom.tsx', 'src/components/OverviewRuler.css',
      'src/components/ThoughtEdgeView.tsx', 'src/lib/canvas-dimensions.ts', 'src/lib/use-canvas-viewport-styles.ts',
      'src/lib/canvas-function-styles.ts', 'src/design-system/typography-surfaces.css']) {
      const { checks } = planChecks([file], { ci });
      for (const name of ['test-overview-ruler-ui.mjs', 'test-native-mind-map.mjs', 'test-context-sources-ui.mjs', 'test:node-display']) {
        assert.ok(checks.includes(name), file + ' must run ' + name);
      }
    }
  }
});

test('shared magnetic sorting exercises both consumers, including on the CI library host', () => {
  assert.ok(sharedServer.has('test:todo-ui'));
  for (const path of ['src/lib/magnetic-sort/geometry.ts', 'src/lib/magnetic-sort/use-magnetic-sort.ts',
    'src/lib/magnetic-sort/magnetic-sort.css', 'scripts/magnetic-sort.test.ts']) {
    for (const ci of [true, false]) {
      const plan = planChecks([path], { ci });
      assert.ok(plan.jobs.library && plan.checks.includes('test:todo-ui'), path);
      assert.equal(plan.checks.includes('test:library-magnetic-ui'), !ci, path);
    }
  }
  for (const path of ['src/lib/reading/sources.ts', 'src/lib/video.ts', 'src/lib/use-todo-reorder.ts', 'src/components/TodoRowActions.tsx', 'src/lib/todo.ts']) {
    assert.ok(planChecks([path]).checks.includes('test:todo-ui'), path);
  }
});

test('chapter structure covers document mapping, per-level visibility and both reader entries', () => {
  for (const file of ['src/components/StructureEntry.tsx', 'src/components/StructureManager.css', 'src/lib/structure/surface.ts',
    'src/components/structure/ChapterTree.tsx', 'src/components/MaterialReader.tsx', 'src/lib/overview-ruler.ts',
    'scripts/test-structure.mjs', 'scripts/test-structure-manager-ui.mjs']) {
    assert.ok(planChecks([file]).checks.includes('test:structure'), file);
  }
});

test('reading and video checks follow the affected material and its consumers locally and in CI', () => {
  const reading = ['test:reading', 'test-reading-ui.mjs'];
  const video = ['test:video', 'test-video-material-ui.mjs'];
  assert.ok(sharedServer.has(reading[1]) && sharedServer.has(video[1]));
  for (const ci of [false, true]) {
    function check(paths, expected, excluded = []) {
      for (const path of paths) {
        const { checks } = planChecks([path], { ci });
        for (const test of expected) assert.ok(checks.includes(test), path + ' should select ' + test);
        for (const test of excluded) assert.ok(!checks.includes(test), path + ' should skip ' + test);
      }
    }
    check(['src/components/ReadingTools.tsx', 'src/components/PdfDocumentView.tsx', 'src/lib/reading/archive.ts',
      'src/lib/local-backup.ts', 'src/lib/normalize-graph.ts', 'src/store/index.ts', 'scripts/reading.test.ts',
      'scripts/test-reading-ui.mjs'], reading, video);
    check(['src/components/pdf-reading/History.tsx', 'src/components/PdfReading.css', 'src/lib/reading/pdf-gestures.js',
      'scripts/pdf-activity.test.mjs'], [...reading, 'test-pdf-reading-dock-ui.mjs', 'test-pdf-reading-layout-ui.mjs']);
    check(['src/components/VideoMaterial.tsx', 'src/lib/video-storage.ts', 'src/lib/video.ts',
      'scripts/video.test.ts', 'scripts/test-video-material-ui.mjs'], video, reading);
    check(['src/lib/todo-canvas.ts', 'src/components/TodoList.tsx'], [video[1]], reading);
    check(['public/whats-new/zoom-ladder-zh.mp4'], [video[1], 'test:visual-catalog'], reading);
    check(['src/lib/portable-json.ts'], ['test:video'], [...reading, video[1]]);
    check(['src/lib/attachment-vault.ts', 'src/components/MaterialReader.tsx'], [...reading, ...video]);
    check(['src/lib/reading/model.ts', 'src/lib/reading/sources.ts'], [...reading, video[1], 'test:todo-ui']);
  }
});

test('empty changes and prose skip application checks, design tokens keep their own contract', () => {
  for (const paths of [[], ['docs/reference/interaction-contract.md', 'CONTRIBUTING.md']]) {
    assert.deepEqual(planChecks(paths).checks, []);
    assert.deepEqual(enabled(planChecks(paths)), []);
  }
  for (const ci of [false, true]) {
    for (const name of ['README.md', 'README_ZH.md', 'docs/hero-demo-en.gif', 'docs/hero-demo-zh.gif', 'docs/supporters/support-thoughtdag.svg']) {
      assert.deepEqual(planChecks([name], { ci }).checks, ['test-project-readme-ui.mjs']);
    }
    assert.deepEqual(new Set(planChecks(['DESIGN.md'], { ci }).checks), new Set([
      'test:design', 'test-component-recipes-ui.mjs', 'test-visual-spacing-ui.mjs', 'test:side-cards',
    ]));
  }
});

test('condensing, copying, and old graph imports exercise ordinary turns in local and CI checks', () => {
  assert.ok(sharedServer.has('test-condense-ui.mjs'));
  for (const ci of [false, true]) {
    for (const path of ['src/lib/condense.ts', 'src/lib/condense-copy.ts', 'src/lib/node-copy.ts',
      'src/lib/normalize-graph.ts', 'src/lib/canvas-search.ts', 'src/components/ui/CondenseDialog.tsx',
      'src/lib/node-geometry.ts', 'src/lib/content-icons.ts', 'src/components/ThoughtNode.tsx', 'src/App.tsx',
      'scripts/test-condense-ui.mjs', 'scripts/test-conversation-normalization.mjs']) {
      const checks = planChecks([path], { ci }).checks;
      assert.ok(checks.includes('test-condense-ui.mjs') && checks.includes('test-conversation-normalization.mjs'), path);
      if (path.endsWith('CondenseDialog.tsx')) assert.ok(checks.includes('test-reader-drag-cursors-ui.mjs'));
      if (path.endsWith('-copy.ts')) assert.ok(checks.includes('test-selection-operations.mjs'));
    }
  }
});

test('PDF changes run the relevant isolated browser checks locally and in CI', () => {
  const clip = 'test-pdf-clip-ui.mjs', stacks = 'test-pdf-stacks-ui.mjs', large = 'test-large-pdf-import-ui.mjs';
  const text = ['test-pdf-text-selection-ui.mjs', 'test-pdf-cjk-selection-ui.mjs'];
  const targets = [clip, stacks, large, ...text];
  for (const check of targets) assert.ok(sharedServer.has(check), check);
  for (const ci of [false, true]) {
    const selected = path => planChecks([path], { ci }).checks.filter(name => targets.includes(name)).sort();
    for (const check of targets) assert.deepEqual(selected('scripts/' + check), [check]);
    for (const [file, checks] of [
      ['src/lib/pdf-region-clip.ts', [clip]],
      ['src/lib/use-region-selection.ts', [clip]],
      ['runtime/design-system/cursors.css', [clip]],
      // Clip imports the pixel reader directly. The other four use it via original-file-browser.
      ['scripts/fixtures/png-pixels.mjs', targets],
      ['scripts/fixtures/original-file-browser.mjs', [stacks, large, ...text]],
      ['src/components/PdfLayerPicker.tsx', [stacks]],
      ['src/lib/pdf-text-layout.ts', text],
      ['src/lib/pdf-native-highlights.ts', [stacks, ...text]],
      ['src/lib/pdf-file-worker.ts', [stacks, large]],
      ['src/components/PdfDocumentView.tsx', [clip, stacks, ...text]],
      ['src/lib/pdf-document-cache.ts', targets],
      ['src/components/OfficeDocumentEditor.tsx', []],
    ]) assert.deepEqual(selected(file), [...checks].sort(), file);
  }
});

test('coverage follows core changes and can validate its reference pages without application jobs', () => {
  for (const ci of [false, true]) {
    for (const [file, expected] of [
      ['rule-coverage', ['rules:check']], ['design-system-audit', ['rules:check']],
      ['design-acceptance', ['rules:check', 'test:design']], ['visual-spacing', ['test:design']],
    ]) {
      const plan = planChecks(['docs/reference/' + file + '.md'], { ci });
      assert.deepEqual(plan.checks, expected);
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
    assert.ok(checks('src/lib/mentions.ts').includes('test:visual-catalog'));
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

test('start outline pixels follow the node shell, disclosures and input layouts locally and in CI', () => {
  const suite = 'test-start-node-outline-ui.mjs';
  const paths = ['src/index.css', 'src/components/ThoughtNode.tsx', 'src/components/ConversationSurface.css',
    'src/components/NodeMetadataEditor.tsx', 'src/components/NodeHighlightsSection.tsx', 'src/components/NodeOverview.css',
    'src/components/NodeConnectionLayout.css', 'src/components/NodeInputRegion.tsx', 'src/lib/graph.ts',
    'src/lib/edge-edit.ts', 'src/lib/canvas-dimensions.ts', 'src/lib/use-canvas-viewport-styles.ts',
    'scripts/fixtures/canvas-camera.mjs', 'scripts/fixtures/interaction-app.mjs', 'scripts/fixtures/png-pixels.mjs', 'scripts/' + suite];
  assert.ok(sharedServer.has(suite));
  for (const ci of [false, true]) {
    const selected = files => planChecks(files, { ci }).checks.filter(name => name === suite);
    for (const path of paths) assert.deepEqual(selected([path]), [suite], path);
    assert.deepEqual(selected(paths), [suite]);
    assert.deepEqual(selected(['src/components/ui/Button.tsx']), []);
  }
});

test('reading divider pixels cover the shared projection, card and panel', () => {
  const suite = 'test-reading-dividers-ui.mjs';
  assert.ok(sharedServer.has(suite));
  for (const ci of [false, true]) {
    for (const path of ['src/components/ConversationSurface.css', 'src/components/focus-panel/FocusPanel.css',
      'src/components/NodeMetadataEditor.tsx', 'src/components/NodeHighlightsSection.tsx', 'src/lib/canvas-dimensions.ts',
      'src/lib/canvas-function-styles.ts', 'src/lib/use-canvas-viewport-styles.ts', 'src/design-system/typography-surfaces.css',
      'scripts/fixtures/png-pixels.mjs', 'scripts/' + suite]) {
      assert.ok(planChecks([path], { ci }).checks.includes(suite), path);
    }
  }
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
    assert.deepEqual(selected('src/App.tsx', 'src/index.css'), targets);
    assert.deepEqual(selected('src/components/ui/ConfirmDialog.tsx'), editing.slice(0, 2));
    assert.deepEqual(selected('src/components/ProjectSwitcher.tsx'), [editing[2]]);
    assert.deepEqual(selected('src/components/ui/Button.tsx'), []);
  }
});

test('layout, streaming, queue and Agent rules match their owners and keep standalone fixtures', () => {
  for (const [check, files] of [
    ['test:layout', ['src/lib/layout.ts', 'scripts/test-layout.mjs']],
    ['test-canvas-layout.mjs', ['src/lib/canvas-layout.ts', 'src/lib/layout-engine.ts', 'scripts/test-canvas-layout.mjs']],
    ['test:answer-stream-ui', ['src/components/Markdown.tsx', 'src/components/ui/AnswerProgress.tsx', 'src/components/ConversationSurface.css',
      'src/lib/use-stream-follow.ts', 'src/store/streaming.ts', 'scripts/test-answer-stream-ui.mjs']],
    ['test:prompt-queue', ['src/components/prompt-queue/PromptQueueRow.tsx', 'src/lib/prompt-queue/model.ts', 'src/store/prompt-queues.ts',
      'src/components/SearchBar.tsx', 'src/lib/canvas-search.ts', 'runtime/agents/guidance.cjs',
      'scripts/test-prompt-queue-runtime.mjs', 'scripts/test-prompt-queue-ui.mjs']],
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

test('canvas layer changes exercise the node order and its docked queue together', () => {
  assert.ok(sharedServer.has('test-node-layer-ui.mjs'));
  for (const ci of [false, true]) {
    for (const path of ['src/App.tsx', 'src/index.css', 'src/lib/node-layer.ts', 'src/components/SelectionArrangeMenu.tsx',
      'src/components/prompt-queue/CanvasPromptQueues.tsx', 'src/components/prompt-queue/PromptQueue.css']) {
      const { checks } = planChecks([path], { ci });
      for (const suite of ['test-node-layer.mjs', 'test-node-layer-ui.mjs', 'test:prompt-queue']) {
        assert.ok(checks.includes(suite), path + ' → ' + suite);
      }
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

test('topic actions, sidebar geometry and their browser checks stay coupled', () => {
  const gestures = 'test-mind-map-gestures-ui.mjs';
  const camera = 'test-canvas-sidebar-camera-ui.mjs';
  assert.ok(sharedServer.has(gestures) && sharedServer.has(camera));
  for (const ci of [false, true]) {
    for (const path of ['src/components/TopicLink.tsx', 'src/components/MindMapToolbar.css', 'src/lib/mind-map-preview.ts',
      'src/lib/mind-map-drop.ts', 'src/lib/mind-map-links.ts', 'src/components/MindMapProperties.tsx']) {
      const checks = planChecks([path], { ci }).checks;
      assert.ok(checks.includes(gestures) && checks.includes('test-native-mind-map.mjs'), path);
    }
    for (const path of ['src/components/TopicBodyTools.tsx', 'src/lib/use-canvas-panel-position.ts',
      'src/lib/canvas-sidebar-camera.ts', 'scripts/' + camera]) {
      assert.ok(planChecks([path], { ci }).checks.includes(camera), path);
    }
    assert.ok(planChecks(['scripts/' + gestures], { ci }).checks.includes(gestures));
    assert.ok(planChecks(['src/lib/mind-map-links.ts'], { ci }).checks.includes('test-connection-pairs-ui.mjs'));
  }
});

test('painted spacing checks follow shared measurements and the surfaces they inspect', () => {
  const visual = 'test-visual-spacing-ui.mjs';
  assert.ok(sharedServer.has(visual));
  for (const ci of [false, true]) {
    for (const path of ['src/components/EdgeRoutingControls.tsx', 'src/components/CanvasLayoutPanel.css',
      'src/components/ui/SettingsFields.css', 'src/index.css', 'scripts/fixtures/visual-spacing.mjs',
      'src/design-system/settings-spacing.json', 'scripts/check-settings-spacing.mjs']) {
      const checks = planChecks([path], { ci }).checks;
      for (const suite of [visual, 'test:spacing-ui']) assert.ok(checks.includes(suite), path + ' ' + suite);
    }
    assert.ok(planChecks(['scripts/fixtures/conversation-spacing.mjs'], { ci }).checks.includes(visual));
    const shared = planChecks(['scripts/fixtures/visual-spacing.mjs'], { ci });
    for (const suite of ['test:visual-hosts', 'test:prompt-queue', 'test:side-chat']) {
      assert.ok(shared.checks.includes(suite), 'The shared pixel measurement drives ' + suite);
    }
    assert.ok(shared.jobs.library);
    assert.equal(shared.checks.includes('test:hierarchy-ui'), !ci, 'CI runs the hierarchy check on the library host');
    for (const path of ['scripts/fixtures/surface-spacing.mjs', 'src/components/LandingPage.css',
      'src/components/Tutorial.tsx', 'src/components/ui/OverviewDialog.css', 'src/components/ui/BackupDialog.tsx',
      'src/components/ui/ShareDialog.tsx', 'src/components/ui/MemoryManagerModal.tsx',
      'src/components/ui/MaterialsOverviewModal.tsx', 'src/components/ui/ReleaseNotesDialog.tsx']) {
      assert.ok(planChecks([path], { ci }).checks.includes(visual), path + ' ' + visual);
    }
    for (const component of ['ThoughtNode.tsx', 'ConversationSurface.css', 'ConversationNodeSplit.css',
      'NodeMetadataEditor.tsx', 'NodeHighlightsSection.tsx', 'NodeOverview.css', 'TodoNode.css', 'TodoNode.tsx',
      'QuestionComposerBar.tsx', 'ui/AnswerProgress.tsx', 'ui/ToolProgressLine.tsx', 'ui/AgentTrace.tsx',
      'ui/ApprovalCard.tsx', 'ui/ApprovalPrompt.tsx', 'ui/ReasoningDisclosure.tsx', 'ui/AgentActivityView.css', 'ui/AgentActivityView.tsx',
      'ConversationSplit.css', 'ConversationSplit.tsx', 'CanvasReading.css', 'Markdown.tsx', 'QuestionBubble.tsx',
      'QuestionAttachments.css', 'QuestionAttachments.tsx', 'ui/ResponseActions.tsx',
      'focus-panel/FocusPanel.css', 'focus-panel/index.tsx', 'focus-panel/ReadingPanelShell.tsx',
      'focus-panel/QuestionSection.tsx', 'focus-panel/ResponseSection.tsx',
      'prompt-queue/GuidanceBubbles.tsx', 'prompt-queue/PromptQueue.css']) {
      const path = 'src/components/' + component;
      assert.ok(planChecks([path], { ci }).checks.includes(visual), path);
    }
  }
  assert.ok(uniqueChecks(['build', 'spacing:check']).includes('spacing:check'));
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

test('cursor rules exercise dynamic targets, gestures and exported controls locally and in CI', () => {
  for (const file of ['runtime/design-system/cursors.css', 'scripts/fixtures/cursor.mjs', 'scripts/check-cursors.mjs']) {
    for (const ci of [false, true]) {
      const { jobs, checks } = planChecks([file], { ci });
      assert.ok(jobs.library && jobs.office);
      for (const name of ['test-canvas-cursor-ui.mjs', 'test-cursor-states-ui.mjs', 'test-mind-map-cursor-ui.mjs',
        'test:canvas-file-menu', 'test:canvas-type-ui', 'test:prompt-queue', 'test:runnable-workspace',
        'test-selection-properties-ui.mjs', 'test-selection-region-ui.mjs', 'test-question-draft-surfaces-ui.mjs',
        'test:conversation-split-ui', 'test-stopped-question-ui.mjs', 'test-overview-ruler-navigation-ui.mjs',
        'test-highlighter-ui.mjs', 'test-html-highlights-ui.mjs',
        'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs', 'test-canvas-html-ui.mjs']) {
        assert.ok(checks.includes(name), file + ' should select ' + name);
      }
      for (const name of ['test:library-magnetic-ui', 'test:hierarchy-ui', 'test:office-documents-ui', 'test-pdf-document-ui.mjs']) {
        assert.equal(checks.includes(name), !ci, name + ' has its own CI host');
      }
    }
  }
  for (const file of ['src/components/MindMapTopic.css', 'src/components/MindMapTopic.tsx', 'src/components/NodeConnectionHandles.tsx']) {
    assert.ok(planChecks([file]).checks.includes('test-mind-map-cursor-ui.mjs'), file);
  }
  for (const file of ['src/components/TopicBody.tsx', 'src/components/MindMapToolbar.tsx', 'src/lib/mind-map-body.ts']) {
    assert.ok(planChecks([file]).checks.includes('test-mind-map-body-ui.mjs'), file);
  }
});

test('shared visual checks follow their actual imports, including indirect measurement helpers', () => {
  for (const ci of [false, true]) {
    for (const [fixture, checks] of [
      ['reading-dividers', ['test-reading-dividers-ui.mjs', 'test-node-status-ui.mjs']],
      ['property-detail-cases', ['test:property-detail:ui']],
      ['property-detail-contract', ['test:property-detail:ui', 'test:canvas-type-ui', 'test:spacing-ui']],
      ['visual-spacing', ['test-visual-spacing-ui.mjs', 'test-conversation-gui-ui.mjs', 'test-node-disclosure-ui.mjs']],
      ['png-pixels', ['test-node-status-ui.mjs', 'test-focus-panel-scroll-ui.mjs', 'test-design-composition-ui.mjs']],
    ]) {
      const route = planChecks(['scripts/fixtures/' + fixture + '.mjs'], { ci });
      for (const name of checks) assert.equal(route.checks.filter(c => c === name).length, 1, fixture + ' → ' + name);
      if (fixture === 'reading-dividers') assert.ok(!route.checks.includes('test-selection-surface-ui.mjs'));
    }
    for (const path of ['src/design-system/disclosures.css', 'src/design-system/MetadataFields.tsx']) {
      const { checks } = planChecks([path], { ci });
      assert.ok(checks.includes('test-node-status-ui.mjs') && checks.includes('test-reading-dividers-ui.mjs'), path);
    }
  }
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

test('each negative gate follows its checker and shared gate wiring covers every registration', () => {
  assert.deepEqual(gates('scripts/check-typography-render.mjs'), ['test:typography-gate']);
  assert.deepEqual(gates('scripts/check-cursors.mjs'), ['test:cursor-gate']);
  assert.deepEqual(gates('scripts/check-spacing-sources.mjs'), ['test:spacing-gate']);
  assert.deepEqual(gates('scripts/test-page-hierarchy-gate.mjs'), ['test:hierarchy-gate']);
  assert.deepEqual(gates('scripts/check-design-controls.mjs'), ['test:controls-gate']);
  assert.deepEqual(gates('scripts/test-design-controls-gate.mjs'), ['test:controls-gate']);
  assert.deepEqual(gates('scripts/check-design-sources.mjs'), ['test:typography-gate', 'test:controls-gate']);
  for (const path of ['scripts/design-registry-vite.ts', 'scripts/fixtures/design-registry-gate.mjs', 'vite.config.ts']) {
    assert.deepEqual(gates(path), ['test:typography-gate', 'test:controls-gate', 'test:cursor-gate', 'test:spacing-gate', 'test:hierarchy-gate']);
  }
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

test('card folds and reading disclosures use the shared browser locally and in CI', () => {
  for (const [suite, paths] of [
    ['test-node-fold-ui.mjs', ['src/App.tsx', 'src/components/ThoughtNode.tsx', 'src/components/TodoNode.tsx',
      'src/components/NodeHeaderControls.tsx', 'src/components/NodeContextMenu.tsx', 'src/store/slices/nodes.ts',
      'src/store/slices/history.ts', 'src/lib/node-detail.ts', 'src/lib/semantic-zoom-state.ts']],
    ['test-node-disclosure-ui.mjs', ['src/components/ThoughtNode.tsx', 'src/components/NodeMetadataEditor.tsx',
      'src/components/NodeConnectionLayout.css', 'src/components/NodeOverview.css', 'src/components/SelectionInspector.tsx',
      'src/lib/use-dismissable-layer.ts', 'src/lib/reveal-control.ts',
      'src/components/ui/ReasoningDisclosure.tsx', 'src/components/ui/AgentActivityView.tsx',
      'src/lib/use-stable-node-view-height.ts', 'scripts/test-node-height-interactions-ui.mjs', 'scripts/fixtures/canvas-camera.mjs']],
  ]) {
    assert.ok(sharedServer.has(suite));
    for (const path of [...paths, 'scripts/' + suite, 'scripts/fixtures/interaction-app.mjs']) {
      for (const ci of [false, true]) assert.ok(planChecks([path], { ci }).checks.includes(suite), path);
    }
  }
});

test('reading anchors are exercised by Markdown editors and live answer completion', () => {
  const panel = 'test-focus-panel-scroll-ui.mjs';
  assert.ok(sharedServer.has(panel));
  for (const path of ['src/components/focus-panel/index.tsx', 'src/lib/reveal-control.ts', 'scripts/' + panel]) {
    for (const ci of [false, true]) assert.ok(planChecks([path], { ci }).checks.includes(panel), path);
  }
  for (const path of ['src/components/MarkdownViewportAnchor.tsx', 'src/lib/markdown-viewport.ts', 'src/lib/viewport-anchor.ts']) {
    for (const ci of [false, true]) {
      const { checks } = planChecks([path], { ci });
      assert.ok(checks.includes(panel), path);
      assert.ok(checks.includes('test-reader-markdown-edit-ui.mjs'), path);
      assert.ok(checks.includes('test:answer-stream-ui'), path);
    }
  }
});

test('shared design changes run implementation, specimen and product checks in local and CI plans', () => {
  const surfaces = ['test:design-ui', 'test-design-composition-ui.mjs', 'test-context-menus-ui.mjs',
    'test-focus-panel-scroll-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-visual-spacing-ui.mjs'];
  for (const name of surfaces) assert.ok(sharedServer.has(name), name);
  for (const ci of [false, true]) {
    const selects = (path, ...names) => {
      const { checks } = planChecks([path], { ci });
      for (const name of names) assert.ok(checks.includes(name), path + ' must select ' + name);
    };
    for (const name of ['controls', 'disclosures', 'editors']) {
      selects('src/design-system/' + name + '.css', 'test:design', ...surfaces, 'test-edit-dismiss-ui.mjs',
        'test-landing-execution-ui.mjs', 'test-node-execution-ui.mjs', 'test-toolbar-cards-ui.mjs');
    }
    for (const path of ['src/components/ui/Button.tsx', 'src/lib/constants.ts', '.impeccable/design.json',
      'src/components/CanvasReading.css', 'src/components/focus-panel/FocusPanel.css', 'scripts/check-design-controls.mjs', 'scripts/check-design-sources.mjs', 'scripts/design-recipes.mjs']) {
      selects(path, 'test:design');
    }
    selects('src/design-system/MetadataFields.tsx', 'test:design', 'test:design-ui', 'test-visual-spacing-ui.mjs',
      'test-focus-panel-scroll-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-edit-dismiss-ui.mjs');
    for (const file of ['lib/dialog-layout.ts', 'lib/reveal-control.ts', 'lib/feedback-placement.ts', 'components/ui/BackupDialog.tsx', 'components/ui/Toaster.tsx',
      'components/ui/ReleaseNotesDialog.tsx', 'components/ui/WhatsNewDialog.tsx', 'components/ui/ShareDialog.tsx',
      'components/ui/WindowExitDialog.tsx', 'components/ui/OfficeSettings.tsx', 'components/ui/OfficeCloseDialog.tsx',
      'lib/office-document-session.ts', 'lib/persistence.ts', 'lib/window-exit.ts']) {
      selects('src/' + file, 'test-design-composition-ui.mjs');
    }
    for (const source of ['components/ui/AgentPermissionChip.tsx', 'components/ui/AgentToolSettings.tsx', 'design-system/disclosures.css']) {
      selects('src/' + source, 'test-toolbar-states-ui.mjs');
    }
    for (const path of ['src/lib/office-document-session.ts', 'src/components/ui/OfficeSettings.tsx',
      'src/components/OfficeDocumentEditor.tsx', 'scripts/test-office-settings-ui.mjs', 'scripts/fixtures/canvas-camera.mjs',
      'scripts/fixtures/office-document-fixture.mjs']) selects(path, 'test:office-settings-ui');
    for (const source of ['scripts/test-desktop-close.mjs', 'scripts/test-window-exit-ui.mjs']) {
      selects(source, 'test-design-composition-ui.mjs');
    }
    selects('src/lib/use-dismissable-layer.ts', 'test-context-menus-ui.mjs', 'test-design-composition-ui.mjs');
    selects('src/lib/anchored-menu.ts', 'test-context-menus-ui.mjs', 'test-attachment-menu-ui.mjs', 'test:canvas-file-menu', 'test:todo-ui');
    selects('scripts/fixtures/control-layout.mjs', 'test:design-ui', 'test-design-composition-ui.mjs',
      'test-context-menus-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-node-format-ui.mjs', 'test-file-node-layout-ui.mjs');
    selects('scripts/fixtures/visual-spacing.mjs', 'test:design-ui', 'test-node-disclosure-ui.mjs', 'test-focus-panel-scroll-ui.mjs');
    selects('src/lib/model-sources.ts', 'test-landing-execution-ui.mjs', 'test-node-execution-ui.mjs', 'test-toolbar-cards-ui.mjs');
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
    ['src/components/ThoughtNode.tsx', 'test-context-sources-ui.mjs'],
    ['src/components/NodeContextSources.css', 'test-node-numbers-ui.mjs'],
    ['src/components/NodeHeaderControls.tsx', 'test-node-numbers-ui.mjs'],
    ['src/components/ConversationSurface.css', 'test-node-numbers-ui.mjs'],
    ['src/lib/node-numbers.ts', 'test-node-numbers-ui.mjs'],
    ['src/lib/canvas-html-readonly.ts', 'test-node-numbers-ui.mjs'],
    ['src/components/TodoNode.tsx', 'test-node-numbers-ui.mjs'],
    ['src/components/TodoNode.tsx', 'test-context-sources-ui.mjs'],
    ['src/components/NodeMetadataEditor.tsx', 'test-node-metadata-ui.mjs'],
    ['src/components/ui/NodeExecutionPicker.tsx', 'test-node-status-ui.mjs'],
    ['src/lib/model-sources.ts', 'test-node-status-ui.mjs'],
    ['src/components/NodeOverview.tsx', 'test-overview-presentation-ui.mjs'],
    ['src/lib/node-detail.ts', 'test-compact-overview-ui.mjs'],
    ['src/components/NodeContextSources.css', 'test-context-sources-ui.mjs'],
    ['src/components/NodeConnectionLayout.css', 'test-context-sources-ui.mjs'],
    ['src/components/NodeResizeControls.tsx', 'test-node-height-interactions-ui.mjs'],
    ['src/design-system/StyleGuide.tsx', 'test:design-ui'],
    ['src/components/ui/GlobalTooltip.tsx', 'test-tooltip-ui.mjs'],
    ['src/lib/tooltip.ts', 'test-tooltip-ui.mjs'],
    ['src/components/ConversationSplit.tsx', 'test-tooltip-ui.mjs'],
    ['src/lib/tooltip.ts', 'test-canvas-html-ui.mjs'],
    ['src/lib/tooltip.ts', 'test:canvas-html-dark'],
    ['src/components/CanvasCreationMenu.tsx', 'test-canvas-creation-ui.mjs'],
    ['src/components/ui/CodeSettings.tsx', 'test-canvas-creation-ui.mjs'],
  ]) assert.ok(planChecks([file]).checks.includes(check), file);
});

test('shared motion and list behavior follow all their consumers', () => {
  for (const ci of [false, true]) {
    for (const source of ['src/components/CanvasControls.tsx', 'src/lib/canvas-tool-layout.ts', 'src/lib/selection-pad-placement.ts']) {
      const { jobs } = planChecks([source], { ci });
      assert.ok(jobs.performance && jobs.parity, source);
    }
    const motion = planChecks(['src/lib/motion.ts'], { ci });
    assert.ok(motion.jobs.performance && motion.jobs.parity && motion.jobs.library);
    for (const name of ['test:prompt-queue', 'test:todo-ui', 'test-canvas-creation-ui.mjs', 'test-node-navigation-ui.mjs']) {
      assert.ok(motion.checks.includes(name), name);
    }
    assert.ok(planChecks(['src/lib/option-list.ts'], { ci }).checks.includes('test:visual-catalog'));
  }
});

test('landing and insertion changes exercise real execution controls', () => {
  for (const file of ['src/App.tsx', 'src/lib/canvas-insertion.ts']) {
    for (const ci of [true, false]) assert.ok(planChecks([file], { ci }).checks.includes('test:runnable-nodes'), file);
  }
});

test('storage migration checks follow their data paths in local and CI plans', () => {
  const disk = 'test:disk-migration', data = 'test-project-data-migration.mjs', merge = 'test-merge-legacy-storage.mjs';
  const selected = {
    'src/lib/persistence.ts': [disk], 'src/lib/disk-storage.ts': [disk],
    'runtime/project-database.cjs': [disk, data], 'runtime/browser-storage.cjs': [disk, data],
    'runtime/storage-lock.cjs': [disk, data], 'runtime/merge-legacy-storage.cjs': [disk, data, merge],
    'runtime/storage-library.cjs': [disk, data, merge], 'runtime/managed-documents.cjs': [merge],
    'runtime/named-canvas-folders.cjs': [data, merge], 'scripts/migrate-project-data.mjs': [data],
    'scripts/test-disk-migration.mjs': [disk], 'scripts/test-project-data-migration.mjs': [data],
    'scripts/test-merge-legacy-storage.mjs': [merge], 'src/components/ui/Button.tsx': [], 'README.md': [],
  };
  for (const ci of [false, true]) {
    for (const [file, expected] of Object.entries(selected)) {
      const checks = planChecks([file], { ci }).checks;
      assert.deepEqual(checks.filter(name => [disk, data, merge].includes(name)), expected, file);
    }
    const checks = planChecks(Object.keys(selected), { ci }).checks;
    for (const name of [disk, data, merge]) assert.equal(checks.filter(check => check === name).length, 1);
  }
  assert.deepEqual(scripts[disk].split(' && '), ['node scripts/test-disk-migration.mjs', 'node scripts/test-disk-migration.mjs --sqlite']);
});

test('PDF extraction, compressed history and topic snapshots retain independent checks', () => {
  const groups = {
    'test-pdf-extract.mjs': ['server.mjs', 'runtime/pdf-extract.mjs', 'runtime/local-temp.cjs', 'scripts/test-pdf-extract.mjs'],
    'test:zstd-frames': ['runtime/zstd-frames.cjs', 'src/lib/adapters/dsh-zstd.ts', 'scripts/test-zstd-frames.mjs'],
    'test-topic-snapshot.mjs': ['src/lib/topic-snapshot.ts', 'src/lib/office-embedded.ts', 'scripts/test-topic-snapshot.mjs'],
  };
  for (const ci of [false, true]) {
    for (const [name, files] of Object.entries(groups)) {
      for (const file of files) {
        assert.deepEqual(planChecks([file], { ci }).checks.filter(item => Object.hasOwn(groups, item)), [name], file);
      }
      assert.ok(!planChecks(['README.md', 'src/components/ui/Button.tsx'], { ci }).checks.includes(name));
    }
  }
});

for (const [check, paths] of Object.entries({
  'test-folder-node-ui.mjs': ['src/components/CanvasFilesPanel.tsx', 'src/components/CanvasFilesResize.tsx',
    'src/components/CanvasFileTreeControls.tsx', 'src/components/FolderExplorer.tsx', 'src/components/LinkedFolderTree.tsx',
    'src/lib/clipboard-files.ts', 'src/lib/explorer-import.ts', 'src/lib/use-explorer-paste.ts', 'scripts/test-folder-node-ui.mjs'],
  'test:side-cards': ['src/lib/side-cards/turn.ts', 'src/lib/side-cards/pptx-html.ts', 'src/lib/side-cards/pptx-merge.ts',
    'src/lib/ui-icons.ts', 'src/components/side-chat/SideDiscussionEditor.tsx', 'src/components/side-chat/SideChat.css',
    'scripts/design-recipes.mjs', 'scripts/fixtures/component-expectations.mjs',
    'src/components/side-chat/CardWorkspace.tsx', 'src/components/side-chat/card-actions.ts', 'src/components/side-chat/SideStudio.tsx',
    'src/lib/office-document-session.ts',
    'scripts/test-side-card-conversion.mjs', 'scripts/test-side-cards-ui.mjs'],
  'test:side-chat': ['src/components/side-chat/SideChatSlot.tsx', 'src/components/side-chat/SideChatBody.css',
    'src/components/ThoughtNode.tsx', 'src/components/NodeContextMenu.tsx',
    'src/components/side-chat/side-chat-view.ts', 'src/lib/side-chat.ts', 'src/lib/side-chat-graph.ts',
    'src/lib/side-discussion.ts', 'src/lib/side-chat-distill.ts',
    'scripts/preview-side-discussion.mjs', 'scripts/test-side-discussion-ui.mjs', 'scripts/test-side-discussion.mjs', 'scripts/test-side-chat-distill.mjs',
    'scripts/test-side-chat.mjs', 'scripts/test-side-chat-ui.mjs', 'scripts/fixtures/vite-test-server.mjs'],
  'test-overview-ruler.mjs': ['src/lib/overview-ruler.ts', 'src/lib/docx-ruler-data.ts', 'src/lib/docx-highlight-drafts.ts',
    'src/lib/ruler-chapters.ts', 'src/lib/structure/model.ts', 'src/store/context-builder.ts', 'scripts/test-overview-ruler.mjs'],
  'test-web-citations-ui.mjs': ['src/components/Markdown.tsx', 'src/lib/rehype-web-citations.ts', 'src/lib/web-references.ts',
    'src/components/ThoughtNode.tsx', 'src/components/focus-panel/ResponseSection.tsx', 'src/store/streaming.ts', 'src/store/slices/nodes.ts',
    'scripts/test-web-citations-ui.mjs', 'scripts/fixtures/vite-test-server.mjs'],
})) {
  test(check + ' runs for its own sources and scripts locally and in CI', () => {
    assert.ok(!sharedServer.has(check));
    for (const ci of [false, true]) {
      for (const path of paths) {
        const { checks, jobs } = planChecks([path], { ci });
        assert.ok(jobs.core && checks.includes(check), path);
      }
      assert.ok(planChecks([], { ci, all: true }).checks.includes(check));
      assert.ok(!planChecks(['src/components/ui/Button.tsx'], { ci }).checks.includes(check));
    }
  });
}

test('message rendering changes exercise each chat surface locally and in CI', () => {
  for (const ci of [false, true]) {
    for (const component of ['Markdown', 'ChatHtmlBlock', 'QuestionBubble', 'side-chat/SideChatMessage']) {
      const { checks } = planChecks(['src/components/' + component + '.tsx'], { ci });
      const expected = component.startsWith('side-chat/') ? ['test:side-cards'] : ['test:todo-ui', 'test-canvas-chat-stream-ui.mjs'];
      for (const check of [...expected, 'test:side-chat', 'test:structure', 'test-chat-media-ui.mjs']) {
        assert.ok(checks.includes(check), component + ' needs ' + check);
      }
    }
    assert.ok(planChecks(['src/components/side-chat/SideChatBody.css'], { ci }).checks.includes('test:structure'));
    for (const file of ['runtime/chat-media.mjs', 'src/lib/chat-stream.ts', 'src/components/ui/AgentActivityView.tsx',
      'src/lib/answer-assets.ts', 'runtime/agents/codex-tool-activity.mjs']) {
      const { checks } = planChecks([file], { ci });
      for (const name of ['test:agent-activity', 'test-chat-media-ui.mjs', 'test-activity-images-ui.mjs', 'test-canvas-chat-stream-ui.mjs']) {
        assert.ok(checks.includes(name), file + ' needs ' + name);
      }
    }
    for (const file of ['runtime/chat-media.mjs', 'scripts/fixtures/chat-media.mjs']) {
      const { checks } = planChecks([file], { ci });
      for (const name of ['test:explicit-context', 'test:plan-chat', 'test-copilot-connections.mjs']) {
        assert.ok(checks.includes(name), file + ' needs ' + name);
      }
    }
    for (const file of ['runtime/chat-media.mjs', 'scripts/fixtures/chat-media.mjs', 'src/lib/chat-stream.ts', 'src/lib/answer-assets.ts']) {
      const { checks } = planChecks([file], { ci });
      for (const name of ['test:structure', 'test:todo-ui', 'test:side-cards', 'test:edge-routing', 'test-chat-media-ui.mjs']) {
        assert.ok(checks.includes(name), file + ' needs ' + name);
      }
    }
    const exportChecks = planChecks(['src/lib/export.ts'], { ci }).checks;
    assert.ok(exportChecks.includes('test-chat-media-ui.mjs') && exportChecks.includes('test:edge-routing'));
    for (const file of ['src/lib/adapters/turn-media.ts', 'src/lib/adapters/pi-session.ts', 'scripts/test-turn-context.mjs']) {
      const { checks } = planChecks([file], { ci });
      assert.ok(checks.includes('test:explicit-context'), file + ' needs the turn import and explicit context suite');
    }
    for (const path of ['src/components/CanvasChat.tsx', 'src/lib/canvas-chat.ts', 'scripts/test-canvas-chat-stream-ui.mjs']) {
      assert.ok(planChecks([path], { ci }).checks.includes('test-canvas-chat-stream-ui.mjs'), path);
    }
  }
});

test('layout and store changes run side chat logic once, with or without the UI suite', () => {
  for (const ci of [false, true]) {
    const side = files => planChecks(files, { ci }).checks.filter(name => name.includes('side-chat'));
    for (const file of ['src/lib/layout.ts', 'src/lib/canvas-layout.ts', 'src/lib/frames.ts',
      'src/store/slices/history.ts', 'src/store/slices/llm.ts', 'src/store/slices/nodes.ts']) {
      assert.deepEqual(side([file]), ['test-side-chat.mjs'], file);
      assert.deepEqual(side([file, 'src/components/side-chat/SideChatBody.tsx']), ['test:side-chat'], file);
    }
  }
});

test('ruler and edge changes run anchors once and preserve both export themes', () => {
  for (const ci of [false, true]) {
    const { checks } = planChecks(['src/lib/ruler-design.ts', 'src/lib/edge-anchors.ts'], { ci });
    assert.ok(checks.includes('test:edge-routing'));
    assert.ok(!checks.includes('test-edge-anchors.mjs'));
    assert.ok(checks.includes('test-canvas-html-ui.mjs') && checks.includes('test:canvas-html-dark'));
  }
});

test('combined suites replace their children only when the parent was selected', () => {
  const families = {
    'test:explicit-context': ['test:turn-context'],
    'test:prompt-queue': ['test-prompt-queue-ui.mjs'],
    'test:node-display:ui': ['test:property-detail:ui', 'test:canvas-type-ui', 'test:spacing-ui'],
    'test:runnable-nodes': ['test:node-run-service', 'test:managed-notebook', 'test:jupyter-runtime', 'test:runnable-preview',
      'test:runnable-observer', 'test:runnable-workspace', 'test-runnable-nodes-ui.mjs', 'test-runnable-workspace-ui.mjs'],
    'test:disk-migration': ['test-disk-migration.mjs'],
    'test:structure': ['test-structure.mjs', 'test-structure-manager-ui.mjs'],
    'test:office-documents-ui': ['test-office-document-ui.mjs', 'test-office-document-preview-ui.mjs'],
    'test:office-documents': ['test-office-highlight-index.mjs'],
    'test:node-deletion': ['test-node-deletion.mjs'],
    build: ['test:property-detail', 'cursor:check', 'spacing:registry', 'typography:check', 'hierarchy:check'],
  };
  for (const [parent, children] of Object.entries(families)) {
    assert.deepEqual(uniqueChecks([...children, parent, parent]), [parent]);
    assert.deepEqual(uniqueChecks(children), children);
    // A variant such as --sqlite or --quick cannot replace the default invocation.
    for (const child of children.filter(name => name.endsWith('.mjs'))) {
      assert.ok(scripts[parent].split(/\s*&&\s*/).includes('node scripts/' + child), parent + ' must run ' + child);
    }
  }
  const checks = planChecks(['runtime/node-run-service.cjs']).checks;
  assert.ok(checks.includes('test:node-run-service'));
  for (const file of ['runtime/managed-notebook.cjs', 'runtime/managed-notebook.py', 'scripts/test-managed-notebook.mjs']) {
    assert.ok(planChecks([file], { ci: true }).checks.includes('test:managed-notebook'), file);
  }
  assert.ok(!checks.includes('test:runnable-nodes'));
  for (const ci of [true, false]) {
    for (const file of ['src/components/RunnableEnvironmentPanel.tsx', 'scripts/fixtures/runnable-workspace.mjs']) {
      assert.ok(planChecks([file], { ci }).checks.some(check => ['test:runnable-workspace', 'test:runnable-nodes'].includes(check)), file);
    }
    for (const file of ['src/lib/use-node-selection-click.ts', 'src/lib/runnable-node.ts', 'runtime/node-run-http.cjs']) {
      assert.ok(planChecks([file], { ci }).checks.includes('test:runnable-nodes'), file);
    }
  }
  const combined = planChecks(['src/components/ContentNode.tsx']).checks;
  assert.ok(combined.includes('test:office-documents'));
  assert.ok(!combined.includes('test-office-highlight-index.mjs'));
});

test('responsive journeys run for their own product, fixtures and script, in both plans', () => {
  const paths = {
    'test-typography-ui.mjs': ['src/design-system/typography-canvas.json', 'scripts/fixtures/screen-font.mjs'],
    'test-component-recipes-ui.mjs': ['scripts/fixtures/component-expectations.mjs', 'scripts/design-recipes.mjs', 'src/components/NodeOverview.css'],
    'test-node-content-height-ui.mjs': ['src/components/ConversationNodeSplit.css', 'src/lib/node-content-height.ts'],
    'test-conversation-content-fit-ui.mjs': ['src/components/ConversationSplit.tsx', 'src/lib/node-geometry.ts'],
    'test-codex-approval-ui.mjs': ['src/components/ui/CodexApprovalCard.css', 'src/components/ConversationSplit.tsx', 'src/lib/anchored-menu.ts', 'scripts/fixtures/control-layout.mjs'],
    'test-agent-activity-ui.mjs': ['src/components/ui/AgentActivityView.tsx', 'src/components/ConversationNodeSplit.css'],
    'test-page-scroll-chain-ui.mjs': ['src/components/focus-panel/FocusPanel.css', 'src/lib/ui-scale.ts'],
    'test-reader-markdown-edit-ui.mjs': ['src/components/ContentNode.tsx', 'scripts/fixtures/editor-presentation.mjs'],
    'test-frame-settings-ui.mjs': ['src/components/FrameNode.tsx', 'src/lib/frames.ts'],
    'test-canvas-state-scope-ui.mjs': ['src/lib/use-canvas-state-attribute.ts', 'src/lib/use-canvas-viewport-styles.ts',
      'src/design-system/scrims.css', 'src/components/TaskMonitor.tsx', 'src/components/OverviewRuler.css', 'runtime/design-system/cursors.css'],
    'test-node-resize-ui.mjs': ['src/components/NodeResizeControls.tsx', 'src/lib/canvas-geometry-session.ts'],
    'test-canvas-alignment-ui.mjs': ['src/components/CanvasAlignmentGuides.tsx', 'src/lib/canvas-alignment.ts', 'scripts/fixtures/drag-surface.mjs'],
    'test-conversation-gui-ui.mjs': ['src/design-system/MetadataFields.tsx', 'src/components/NodeMetadataEditor.tsx', 'scripts/fixtures/control-layout.mjs'],
    'test-node-details-ui.mjs': ['src/components/NodeHeaderControls.tsx', 'src/lib/use-dismissable-layer.ts'],
    'test-response-actions-ui.mjs': ['src/components/ui/ResponseActions.tsx', 'scripts/fixtures/node-header-actions.mjs'],
    'test-action-reveal-ui.mjs': ['src/components/Markdown.tsx', 'src/components/QuestionAttachments.css', 'src/components/PdfDocumentView.tsx',
      'src/components/ProjectSwitcher.tsx', 'src/components/focus-panel/AttachmentsSection.tsx', 'src/components/ui/MemoryPage.tsx',
      'src/components/ui/TimelineOverviewModal.tsx', 'src/components/ui/HighlightsOverviewModal.tsx'],
    'test-search-navigation-ui.mjs': ['src/components/SearchBar.tsx', 'src/lib/option-list.ts', 'src/lib/canvas-search.ts',
      'src/lib/motion.ts', 'src/components/ui/NodeMention.tsx', 'src/lib/canvas-node-navigation.ts'],
    'test-node-navigation-ui.mjs': ['src/components/ui/TimelineBar.tsx', 'src/components/ui/TimelineOverviewModal.tsx',
      'src/lib/canvas-node-navigation.ts', 'src/lib/canvas-tool-layout.ts', 'src/components/CanvasControls.tsx',
      'src/lib/option-list.ts', 'src/lib/timeline.ts', 'src/lib/frames.ts', 'src/lib/panel-shift.ts', 'scripts/fixtures/canvas-camera.mjs'],
    'test-canvas-creation-ui.mjs': ['src/components/CanvasCreationMenu.tsx', 'src/components/CanvasControls.tsx', 'src/lib/canvas-tool-layout.ts'],
    'test-node-content-scroll-ui.mjs': ['src/components/ContentNode.tsx', 'src/lib/content.ts', 'scripts/fixtures/docx-fixture.mjs'],
    'test-node-size-stability-ui.mjs': ['src/components/NodeResizeControls.tsx', 'src/lib/node-geometry.ts'],
    'test-material-reader-layout-ui.mjs': ['src/components/MaterialReaderHeader.css', 'scripts/fixtures/original-file-browser.mjs'],
    'test-toolbar-responsive-ui.mjs': ['src/lib/use-responsive-canvas-header.ts', 'scripts/fixtures/canvas-model-picker.mjs'],
    'test-canvas-history-shortcuts-ui.mjs': ['src/lib/menu-keyboard.ts', 'src/store/slices/history.ts'],
    'test-node-model-picker-ui.mjs': ['src/components/ui/ModelPicker.tsx', 'src/lib/anchored-menu.ts', 'scripts/fixtures/node-picker.mjs'],
    'test-node-input-zoom-ui.mjs': ['src/components/NodeInputRegion.css', 'scripts/fixtures/node-drafts.mjs'],
    'test-canvas-detail-ui.mjs': ['src/components/CanvasDetailControl.tsx', 'src/lib/semantic-zoom-state.ts'],
    'test-connection-drop-ui.mjs': ['src/lib/question-draft.ts', 'src/lib/use-node-selection-click.ts'],
  };
  for (const ci of [false, true]) {
    const selected = file => planChecks([file], { ci }).checks;
    const unrelated = selected('src/components/ui/ConfirmDialog.tsx');
    for (const [file, name] of [
      ['src/lib/canvas-alignment.ts', 'test-canvas-alignment.mjs'],
      ['src/lib/arrange-selection.ts', 'test-arrange-selection.mjs'],
      ['src/lib/frames.ts', 'test-frame-settings.mjs'],
    ]) {
      assert.ok(selected(file).includes(name) && selected('scripts/' + name).includes(name), name);
      assert.ok(!unrelated.includes(name));
    }
    for (const [name, sources] of Object.entries(paths)) {
      assert.ok(sharedServer.has(name), name);
      assert.ok(!unrelated.includes(name), 'Unrelated dialog runs ' + name);
      for (const source of [...sources, 'scripts/' + name]) {
        assert.ok(existsSync(new URL('../' + source, import.meta.url)), source);
        assert.ok(selected(source).includes(name), source + ' must select ' + name);
      }
      if (name !== 'test-connection-drop-ui.mjs') assert.ok(selected('src/design-system/controls.css').includes(name), name);
    }
    assert.ok(selected('scripts/fixtures/drag-surface.mjs').includes('test-canvas-cursor-ui.mjs'));
    const isolated = {
      'test-file-sharing-ui.mjs': ['src/components/ui/ShareDialog.tsx', 'src/lib/viewer-mode.ts'],
      'test-function-disk-storage-ui.mjs': ['src/lib/function-profiles.ts', 'runtime/browser-storage.cjs'],
      'test-canvas-html-fidelity.mjs': ['src/lib/canvas-html-assets.ts', 'scripts/fixtures/node-header-actions.mjs'],
    };
    for (const [name, sources] of Object.entries(isolated)) {
      assert.ok(!sharedServer.has(name), name);
      assert.ok(!unrelated.includes(name), name);
      for (const source of [...sources, 'scripts/fixtures/vite-test-server.mjs', 'scripts/' + name]) {
        assert.ok(existsSync(new URL('../' + source, import.meta.url)), source);
        assert.ok(selected(source).includes(name), source + ' must select ' + name);
      }
    }
    for (const name of ['test-semantic-zoom.mjs', 'test-canvas-zoom-spacing.mjs']) {
      assert.ok(!sharedServer.has(name));
      assert.ok(selected('scripts/' + name).includes(name));
      assert.ok(selected('src/lib/semantic-zoom-state.ts').includes(name));
    }
    for (const path of ['src/store/slices/llm.ts', 'scripts/test-reference-context.mjs']) {
      assert.ok(selected(path).includes('test:edge-routing'));
    }
  }
});

test('full plans run each command once, follow script edits and respect dedicated CI jobs', () => {
  const local = planChecks([], { all: true });
  const ci = planChecks([], { all: true, ci: true });
  assert.deepEqual(ci.jobs, local.jobs);
  assert.ok(Object.values(ci.jobs).every(Boolean));
  // Check what actually runs, including npm aliases, suite children and flags.
  const commands = plan => plan.checks.flatMap(name => (scripts[name] ?? 'node scripts/' + name).split(/\s*&&\s*/));
  for (const plan of [local, ci]) {
    const steps = commands(plan);
    assert.deepEqual(steps, [...new Set(steps)]);
    for (const step of steps) {
      for (const file of step.split(/\s+/).filter(arg => arg.startsWith('scripts/'))) {
        assert.ok(existsSync(new URL('../' + file, import.meta.url)), file);
        const self = planChecks([file], { ci: plan === ci });
        assert.ok(commands(self).includes(step), file + ' must run ' + step);
      }
    }
  }
  for (const name of ['test:local-files', 'test:library-geometry', 'test:canvas-motion', 'perf:canvas', 'test:office-documents']) {
    assert.ok(local.checks.includes(name) && !ci.checks.includes(name), name);
  }
  assert.ok(!ci.checks.includes('test:acceptance'));
});

test('combined acceptance cannot silently inherit capture-only modes or a test filter', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'td-full-check-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: {} }));
  const check = 'test-complete-environment.mjs';
  const options = { BASELINE: '1', CONTEXT_SOURCES_CAPTURE_ONLY: '1', FORMAT_ONLY: '1', CHECK_MATCH: 'nonexistent', FIDELITY_THEME: 'dark' };
  writeFileSync(join(cwd, 'scripts', check), [
    "import assert from 'node:assert/strict';",
    'for (const name of ' + JSON.stringify(Object.keys(options)) + ') assert.equal(process.env[name], undefined, name);',
    "assert.equal(process.env.TD_ACCEPTANCE_SAMPLE, 'keep');",
    "console.log('Ran all assertions');",
  ].join('\n'));
  const result = execFileSync(process.execPath, [fileURLToPath(new URL('run-acceptance.mjs', import.meta.url)), '--ci'], {
    cwd, encoding: 'utf8', env: { ...process.env, ...options, TD_ACCEPTANCE_SAMPLE: 'keep',
      THOUGHTDAG_CHECK_PLAN: JSON.stringify({ checks: [check], jobs: { core: true } }) },
  });
  assert.match(result, /Ran all assertions/);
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
  const designBase = git('rev-parse', 'HEAD');
  const skipped = github({ before: designBase });
  assert.equal(skipped.runChecks, false);
  assert.equal(skipped.prepareBrowser, false);
  writeFileSync(join(cwd, 'DESIGN.md'), 'design contract');
  git('add', 'DESIGN.md');
  commit();
  const designOnly = github({ before: designBase });
  assert.equal(designOnly.jobs.core, false);
  assert.ok(designOnly.runChecks && designOnly.prepareBrowser);
  assert.ok(designOnly.checks.includes('test-component-recipes-ui.mjs'));
  const workflow = readFileSync(new URL('../.github/workflows/acceptance.yml', import.meta.url), 'utf8');
  assert.match(workflow, /Prepare browser checks\s+if: fromJSON\(needs\.scope\.outputs\.plan\)\.prepareBrowser\s+run:/);
  for (const event of [{}, { before: '0'.repeat(40) }, { before: '1'.repeat(40) }]) {
    assert.ok(Object.values(github(event).jobs).every(Boolean));
  }
});
