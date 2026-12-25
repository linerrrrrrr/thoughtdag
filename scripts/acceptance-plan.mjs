// The planner has no package dependencies. It runs before npm ci on GitHub.
// A suite replaces a single check only when it uses the same fixture and options.
const covers = {
  'rules:check': ['visual:check'],
  'test:explicit-context': ['test:turn-context'],
  'test:node-display:ui': ['test:property-detail:ui', 'test:canvas-type-ui', 'test:spacing-ui'],
  'test:runnable-nodes': ['test:node-run-service', 'test:jupyter-runtime', 'test:runnable-observer',
    'test:runnable-preview', 'test:runnable-workspace'],
  'test:office-documents': ['test-office-highlight-index.mjs'],
  'test:node-deletion': ['test-node-deletion.mjs'],
  build: ['test:property-detail', 'typography:check', 'cursor:check', 'spacing:check', 'hierarchy:check'],
};

export function uniqueChecks(checks) {
  const selected = new Set(checks);
  const included = new Set([...selected].flatMap(name => covers[name] ?? []));
  return [...selected].filter(name => !included.has(name));
}

// Browser tests that share APP_URL. File and document jobs provision separate
// hosts on GitHub, so only the local runner shares its server with those tests.
const browserChecks = [
  'smoke', 'test-connection-pairs-ui.mjs', 'test:layout-visibility', 'test:canvas-type-ui', 'test:spacing-ui', 'test:design-ui',
  'test-attachment-menu-ui.mjs', 'test-question-draft-surfaces-ui.mjs', 'test-node-input-region-ui.mjs',
  'test-layer-dismiss-ui.mjs', 'test-edit-dismiss-ui.mjs', 'test-inline-fields-ui.mjs',
  'test-toolbar-states-ui.mjs', 'test-ui-scale-ui.mjs', 'test:visual-states-ui',
  'test-node-height-interactions-ui.mjs',
  'test-agent-api-connections-ui.mjs', 'test-status-typography-ui.mjs', 'test-canvas-cursor-ui.mjs',
  'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs', 'test-question-revision-execution-ui.mjs',
  'test-selection-region-ui.mjs', 'test-selection-surface-ui.mjs', 'test-selection-properties-ui.mjs',
  'test-tooltip-ui.mjs', 'test-canvas-creation-ui.mjs', 'test-side-chat-ui.mjs',
  'test-edge-routing-settings-ui.mjs', 'test-canvas-connections-ui.mjs',
];
export const sharedServer = new Set([
  ...browserChecks, 'test:file-links-ui', 'test-document-viewport-ui.mjs', 'test-pdf-document-ui.mjs', 'test-pdf-freeze-ui.mjs',
]);

export function planChecks(paths, { all = false, ci = false } = {}) {
  const files = paths.map(file => file.replaceAll('\\', '/').replace(/^\.\//, ''));
  const hit = (...patterns) => all || files.some(file => patterns.some(pattern => pattern.test(file)));
  const app = hit(/^(?:src\/|runtime\/|desktop\/|public\/|functions\/|dsh\/lib\/|vendor\/design-references\/|server\.mjs$|[^/]+\.html?$)/);
  const tooling = hit(/^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|vite\.config\.ts|scripts\/(?:vite-rendering|source-build[^/]*|source-dependencies)\.[^/]+)$/);
  const shared = tooling || hit(/^index\.html$/, /^src\/(?:App\.tsx|(?:app-entry|main)\.tsx|index\.css|types\.ts|design-system\/(?:typography-[^.]+\.css|editors\.css))$/);
  const canvas = shared || hit(
    /^src\/components\/(?:ThoughtNode|ThoughtEdgeView|ContentNode|FrameNode|CanvasWheelZoom|CanvasDetailControl)/,
    /^src\/components\/(?:Conversation(?:Split|Surface|NodeSplit)|Node(?:ConnectionHandles|ResizeControls|InputRegion|Overview)|OverviewRuler|SelectionResizeControls)/,
    /^src\/lib\/(?:.*viewport|semantic-zoom|canvas-(?:zoom|pan|geometry|typography|dimensions|document-culling|move-gesture|resize-gesture))/,
    /^src\/lib\/(?:node-(?:measurement|geometry|content-height)|use-batched-node-internals|edge-(?:path|anchors))/,
    /^src\/store\/(?:node-measurements|slices\/history)/);
  const host = hit(
    /^src\/components\/(?:Document|ContentNode|MaterialReader|AttachmentHost|FileAttachmentHeader|CanvasReading|ReaderContent)/,
    /^src\/lib\/(?:document-|attachments\.|attachment-vault|open-attachment|node-file|managed-document|panel-shift)/);
  const office = shared || host || hit(
    /^src\/(?:components\/(?:ui\/)?Office|lib\/.*(?:office|docx|xlsx|pptx)|store\/.*(?:office|document)|desktop-bridge\.d\.ts)/i,
    /^runtime\/(?:.*office|storage-lock)/i,
    /^desktop\/(?:main\.js|preload\.js|package.*\.json|scripts\/)/i,
    /^server\.mjs/i,
    /^deploy\/onlyoffice\//i,
    /^scripts\/(?:stage-native-office|fixtures\/office-|test-(?:only)?office-)/i,
    /^\.github\/workflows\/office-documents\.yml/i);
  const documents = canvas || host || hit(
    /^src\/(?:components\/(?:Pdf|OfficeDocument|SelectionRegion|focus-panel\/ReadingPanelShell)|lib\/.*(?:document|docx|pdf|reader|freeze|resize|layout)|store\/.*(?:document|canvas|slices\/graph))/i,
    /^scripts\/(?:fixtures\/(?:original-file-browser|docx-fixture|office-ui-transport|document-zoom-pan)|test-(?:document-|pdf-|office-unavailable))/i,
    /^\.github\/workflows\/document-nodes\.yml/i);
  const library = shared || hit(
    /^src\/(?:components\/(?:CanvasLibrary|ProjectSwitcher|ProjectUuid)|lib\/.*canvas-library|store\/projects|design-system\/collection-page)/,
    /^scripts\/.*canvas-library/,
    /^\.github\/workflows\/canvas-library\.yml/);
  const localFiles = tooling || hit(
    /^runtime\/(?:local-file|canvas-file-tree|managed-documents|agents\/(?:canvas-tools|codex))/,
    /^src\/(?:lib\/(?:local-|agents\/|canvas-files|node-files|managed-document-file|remark-file-citations)|components\/(?:CanvasFile|ConversationLink|Markdown|ui\/AgentActivityView)|desktop-bridge)/,
    /^desktop\/(?:main|preload)\.js/,
    /^scripts\/fixtures\/react-root/, /^scripts\/test-(?:local-|named-canvas-folders|file-links|canvas-file-tree|agent-canvas-nodes)/,
    /^\.github\/workflows\/local-files\.yml/);
  const workbench = hit(/^(?:\.storybook\/|workbench\/|scripts\/(?:workbench-|test-(?:workbench|storybook|component-workbench)))/);
  const parity = canvas || workbench || hit(
    /^src\/(?:design-system\/typography-(?:interface|canvas)|lib\/(?:app-zoom|canvas-function-styles)|components\/(?:NodeConnectionLayout|ZoomText))/,
    /^desktop\/(?:main\.js|preload\.js|package.*\.json|scripts\/)/,
    /^runtime\/(?:design-system|status-pages)\//,
    /^public\/favicon/,
    /^ThoughtDAG\.cmd$/, /^scripts\/test-(?:render-parity|canvas-motion|source-build|source-dependencies|windows-taskbar|desktop-startup)/,
    /^\.github\/workflows\/render-parity\.yml/);
  const performance = canvas || hit(/^scripts\/(?:benchmark-canvas-pan-edit|measure-canvas-pan-edit|canvas-perf-report|test-canvas-perf-report)\.mjs$/);
  const core = app || tooling || workbench || hit(/^(?:scripts\/|eslint\.config\.js$|\.github\/workflows\/acceptance\.yml$)/);
  const jobs = { core, library, localFiles, documents, office, parity, performance };

  const checks = [];
  const add = (condition, ...names) => { if (condition) checks.push(...names); };
  // Keep data integrity and the interaction contracts independent of feature suites.
  add(!ci && hit(/^scripts\/(?:acceptance-plan|run-acceptance)/, /^\.github\/workflows\/acceptance\.yml$/), 'test:acceptance');
  add(core || hit(/^docs\/reference\/(?:rule-coverage|design-acceptance)\.md$/), 'rules:check');
  add(hit(/^scripts\/rule-coverage.*\.(?:mjs|html)$/, /^package\.json$/), 'test:rules');
  add(core, 'lint', 'build', 'test-browser-storage.mjs', 'test:undo', 'test:backup', 'test-node-deletion.mjs', 'test:turn-context',
    'test-node-geometry.mjs', 'smoke', 'test-question-draft-surfaces-ui.mjs');
  add(hit(/^scripts\/fixtures\/browser-checks\.mjs$/), ...(ci ? browserChecks : sharedServer));
  add(hit(/^runtime\/(?:project|browser)-storage/, /^src\/lib\/disk-storage/, /^scripts\/test-project-storage-entry/, /^vite\.config\.ts$/),
    'test-project-storage-entry.mjs');
  add(workbench || hit(/^src\/(?:components\/.*\.tsx|design-system\/typography-registry\.json|App\.tsx)$/), 'storybook:check');
  add(hit(/^(?:DESIGN\.md|src\/(?:index\.css|components\/ConversationSurface\.css)|scripts\/(?:check|test)-design-system\.mjs)$/), 'test:design');
  add(hit(/^design-system\.html$/, /^src\/design-system\/(?:StyleGuide|main|editors\.)/,
    /^scripts\/test-design-system-ui/), 'test:design-ui');
  const gate = hit(/^(?:vite\.config\.ts|package\.json|scripts\/(?:design-registry-vite\.ts|fixtures\/design-registry-gate\.mjs))$/);
  add(gate || hit(/^scripts\/(?:check|test)-typography(?:-.*)?\.mjs$/), 'test:typography-gate');
  add(gate || hit(/^scripts\/(?:check-cursors|test-cursor-(?:gate|registry))\.mjs$/), 'test:cursor-gate');
  add(gate || hit(/^scripts\/(?:check-(?:settings-spacing|spacing-sources)|test-settings-spacing-gate)\.mjs$/), 'test:spacing-gate');
  add(gate || hit(/^scripts\/(?:check-page-hierarchy|test-page-hierarchy-gate)\.mjs$/), 'test:hierarchy-gate');

  const ui = shared || hit(/^src\/(?:components\/|design-system\/|i18n\/)/);
  const visualPolicy = hit(/^scripts\/(?:(?:check-)?visual-states(?:\.data|\.test)?|rule-coverage\.data)\.mjs$/);
  const palette = visualPolicy || hit(/^src\/(?:index\.css|lib\/(?:appearance|ui-icons|content-icons|constants)\.ts)$/,
    /^src\/components\/ConversationSurface\.css$/);
  const visualUI = palette || shared || workbench || hit(/^src\/.*\.(?:css|tsx)$/, /^scripts\/(?:test-visual-(?:catalog|states-ui)|fixtures\/visual-catalog)\./);
  add(visualPolicy || hit(/^package\.json$/), 'test:visual');
  add(visualUI, 'test:visual-catalog', 'test:visual-states-ui');
  add(palette, 'test:design', 'test:design-ui');
  add(palette || hit(/^runtime\/(?:design-system|status-pages)\//, /^scripts\/test-visual-hosts-ui\.mjs$/), 'test:visual-hosts');
  add(palette || hit(/^src\/lib\/canvas-html/, /^scripts\/test-canvas-html-ui\.mjs$/), 'test-canvas-html-ui.mjs', 'test:canvas-html-dark');
  const settings = shared || hit(/^(?:src\/(?:components\/ui\/.*(?:Settings|ConnectionSection)|design-system\/settings-spacing)|scripts\/test-(?:settings-spacing-ui|agent-api-connections-ui))/);
  const cursor = shared || hit(/^(?:runtime\/design-system\/cursors\.css|scripts\/(?:check-cursors|test-.*cursor)|src\/lib\/.*cursor)/);
  add(ui || hit(/^scripts\/test-layout-visibility/), 'test:layout-visibility');
  const dismiss = hit(/^src\/lib\/use-(?:dismissable-layer|inline-edit-dismiss|session-draft)\.ts$/);
  add(dismiss || hit(/^src\/components\/(?:Tutorial|PdfDocumentView|ui\/(?:ConfirmDialog|WorkspaceSettings))\.tsx$/,
    /^scripts\/test-layer-dismiss-ui\.mjs$/), 'test-layer-dismiss-ui.mjs');
  add(dismiss || hit(/^src\/components\/(?:ThoughtNode|NodeMetadataEditor|focus-panel\/(?:Question|Response)Section|ui\/ConfirmDialog)\.tsx$/,
    /^src\/lib\/(?:node-draft-key|question-draft|use-question-execution-draft)\.ts$/, /^scripts\/test-edit-dismiss-ui\.mjs$/), 'test-edit-dismiss-ui.mjs');
  add(dismiss || hit(/^src\/components\/(?:FrameNode|ContentNode|ProjectSwitcher)\.tsx$/, /^src\/lib\/use-markdown-draft\.ts$/,
    /^scripts\/test-inline-fields-ui\.mjs$/), 'test-inline-fields-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|index\.css|lib\/(?:canvas-tool-card-store|use-canvas-tool-card|use-responsive-canvas-header)\.ts)$/,
    /^src\/components\/(?:CanvasToolbarOverflowAction|CanvasLayoutPanel|CanvasDetailControl|CanvasChat)\./,
    /^scripts\/test-toolbar-states-ui\.mjs$/), 'test-toolbar-states-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|index\.css|lib\/(?:app-zoom|ui-scale)\.ts)$/, /^scripts\/test-ui-scale-ui\.mjs$/), 'test-ui-scale-ui.mjs');
  const placement = hit(/^src\/lib\/(?:layout|frames|graph|node-content-height)\.ts$/, /^benchmark\/canvases\/inputs\//);
  add(placement || hit(/^scripts\/test-layout\.mjs$/), 'test:layout');
  add(placement || hit(/^src\/lib\/(?:canvas-layout|layout-)[^/]*\.ts$/, /^src\/components\/CanvasLayout/,
    /^scripts\/test-canvas-layout\.mjs$/), 'test-canvas-layout.mjs');
  // These suites own a mock stream, queue runtime or isolated disk profile.
  add(hit(/^src\/components\/(?:Markdown|MarkdownViewportAnchor|ConversationSplit|ThoughtNode|focus-panel\/ResponseSection)\.tsx$/,
    /^src\/(?:lib\/use-stream-follow|store\/streaming)\.ts$/, /^scripts\/test-answer-stream-ui\.mjs$/), 'test:answer-stream-ui');
  add(hit(/^src\/(?:(?:components|lib)\/prompt-queue\/|store\/prompt-queues\.ts$)/, /^runtime\/agents\/(?:guidance|http)\.cjs$/,
    /^scripts\/test-prompt-queue-(?:ui|runtime)\.mjs$/), 'test:prompt-queue');
  add(hit(/^src\/(?:components\/AgentRulesFile\.tsx|lib\/agents\/canvas-rules\.ts)$/, /^scripts\/test-agent-rules-ui\.mjs$/), 'test:agent-rules');
  add(shared || hit(/^src\/components\/(?:CanvasCreationMenu|ContentNode|ui\/(?:CodeSettings|SettingsNavigation))\.tsx$/,
    /^src\/lib\/(?:runnable-preferences|content|content-icons|menu-keyboard|canvas-insertion)\.ts$/,
    /^scripts\/test-canvas-creation-ui/), 'test-canvas-creation-ui.mjs');
  add(settings, 'test:spacing-ui', 'test-agent-api-connections-ui.mjs');
  add(shared || hit(/^src\/components\/(?:SideChat|SideChatMarks|NodeChatButton|ContentNode|ThoughtNode|RunnableNode|MaterialReader|ui\/(?:SideChatSettings|WorkspaceSettings|SettingsNavigation))\./,
    /^src\/lib\/(?:use-)?side-chat[.-]/, /^src\/store\/side-chats\.ts$/, /^scripts\/test-side-chat-ui\.mjs$/), 'test-side-chat-ui.mjs');
  add(canvas || hit(/^(?:src\/components\/(?:Question|NodeConnection)|scripts\/test-node-input-region)/), 'test-node-input-region-ui.mjs');
  add(hit(/^src\/components\/(?:ThoughtNode|Conversation(?:NodeSplit|Split|Surface)|Node(?:ResizeControls|MetadataEditor|HighlightsSection)|SelectionToolbar)\./,
    /^src\/lib\/(?:node-(?:content-height|geometry)|use-stable-node-view-height)\./, /^scripts\/test-node-height-interactions/),
    'test-node-height-interactions-ui.mjs');
  add(canvas || hit(/^(?:src\/design-system\/typography|scripts\/test-canvas-type-scale)/), 'test:canvas-type-ui');
  add(hit(/^(?:src\/(?:components\/ui\/(?:CanvasPropertyDetail|PropertyPreview)|lib\/(?:property-detail|property-preview|design-rule))|scripts\/test-property-detail)/), 'test:node-display:ui');
  add(shared || hit(/^(?:runtime\/status-pages|src\/design-system\/typography|scripts\/test-status-typography)/), 'test-status-typography-ui.mjs');
  add(cursor || canvas || hit(/^src\/components\/(?:Selection|NodeResize|CanvasControls)/), 'test-canvas-cursor-ui.mjs');
  add(cursor || documents, 'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs');
  add(canvas || hit(/^(?:src\/(?:lib\/canvas-html|components\/(?:Html|Markdown))|scripts\/test-canvas-html)/), 'test-canvas-html-ui.mjs');
  add(hit(/^(?:src\/(?:components\/.*Attachment|lib\/attachment-actions)|scripts\/test-attachment-menu)/), 'test-attachment-menu-ui.mjs');
  add(hit(/^src\/(?:components\/Html(?:AppPreview|MaterialView)|lib\/html-material)/,
    /^scripts\/test-html-report/), 'test-html-report-ui.mjs');
  add(hit(/^src\/(?:lib\/(?:context-|agents\/|node-execution)|store\/(?:context-builder|streaming|slices\/(?:llm|replay)))/,
    /^(?:server\.mjs|runtime\/api-model-sources|dsh\/lib\/index|functions\/api\/|scripts\/fixtures\/packaged-harness)/,
    /^scripts\/test-(?:explicit-context|harness-routing|codex-native-history|api-model-sources)/), 'test:explicit-context');
  add(hit(/^src\/(?:lib\/node-execution|components\/(?:focus-panel\/QuestionSection|NodeInputRegion)|store\/slices\/(?:llm|replay))/,
    /^scripts\/test-question-revision-execution/), 'test-question-revision-execution-ui.mjs');
  add(hit(/^src\/(?:components\/Selection|lib\/(?:canvas-selection|use-node-selection-click))/,
    /^scripts\/test-(?:canvas-selection|selection-(?:surface|region))/),
    'test-canvas-selection.mjs', 'test-selection-region-ui.mjs', 'test-selection-surface-ui.mjs');
  add(hit(/^src\/components\/Selection(?:Inspector|SpringPad|ResizeControls)/,
    /^src\/lib\/(?:node-geometry|canvas-resize-gesture|selection-size-pad)/,
    /^scripts\/test-selection-properties/), 'test-selection-properties-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|lib\/(?:edge-|graph\.|mind-map\.)|store\/slices\/nodes\.|components\/(?:ContentNode|NodeConnectionHandles|ConnectionProperties))/,
    /^scripts\/test-connection-pairs/), 'test-connection-pairs-ui.mjs');
  add(hit(/^src\/components\/ui\/GlobalTooltip/, /^scripts\/test-tooltip-/), 'test-tooltip-ui.mjs');
  add(hit(/^(?:src\/(?:lib\/.*deletion|store\/.*(?:graph|deletion)|components\/NodeContextMenu)|scripts\/test-node-deletion)/), 'test:node-deletion');
  add(hit(/^(?:src\/lib\/(?:edge-|arrange-selection)|src\/components\/(?:ThoughtEdgeView|Edge|Connection)|scripts\/test-edge-)/), 'test:edge-routing');
  add(hit(/^src\/components\/(?:Edge(?:RoutingControls|CurvePreview|AvoidancePreview)|CanvasLayout(?:Choices|Panel)|CanvasSettingSwitch|ui\/WorkspaceSettings)\./,
    /^src\/lib\/edge-(?:routing-|path|anchors|port-selection)/, /^scripts\/(?:test-edge-routing-settings-ui|fixtures\/edge-path-assertions)/),
    'test-edge-routing-settings-ui.mjs');
  add(hit(/^scripts\/(?:test-canvas-connections-ui|fixtures\/edge-path-assertions)/, /^src\/components\/(?:ConnectionProperties|EdgeInspectorControls)\./),
    'test-canvas-connections-ui.mjs');
  add(hit(/^src\/(?:lib\/edge-(?:path|anchors)|components\/(?:ThoughtEdgeView|NodeConnectionHandles))/,
    /^scripts\/test-edge-port-routing/), 'test:edge-routing:ui');
  add(hit(/^(?:runtime\/node-run(?:ner|-http)|src\/(?:components\/RunnableNode|lib\/node-run)|scripts\/test-(?:node-runner|runnable-nodes))/), 'test:runnable-nodes');
  add(hit(/^(?:runtime\/node-run-service|scripts\/test-node-run-service)/), 'test:node-run-service');
  add(hit(/^(?:runtime\/node-jupyter|scripts\/test-jupyter-runtime)/), 'test:jupyter-runtime');
  add(hit(/^(?:src\/lib\/runnable-observer|scripts\/test-runnable-observer)/), 'test:runnable-observer');
  add(hit(/^(?:src\/lib\/runnable-(?:preview|output)|scripts\/runnable-.*\.test)/), 'test:runnable-preview');
  add(hit(/^(?:src\/components\/RunnableWorkspace|scripts\/test-runnable-workspace)/), 'test:runnable-workspace');
  add(hit(/^scripts\/(?:test-)?canvas-perf-report/), 'test-canvas-perf-report.mjs');

  // The reusable CI jobs own their platform and service setup. Locally run the
  // portable counterparts without provisioning servers or using live accounts.
  add(!ci && localFiles, 'test:local-files', 'test:file-links-ui', 'test:agent-canvas-nodes');
  add(!ci && library, 'test:library-organization', 'test:library-geometry', 'test:hierarchy-ui', 'test:library-magnetic-ui');
  add(!ci && office, 'test:office-documents', 'test:office-deployment', 'test:office-documents-ui');
  add(!ci && documents, 'test-office-highlight-index.mjs');
  add(!ci && documents, 'test-document-viewport-ui.mjs', 'test-pdf-document-ui.mjs', 'test-pdf-freeze-ui.mjs', 'test-document-zoom-pan.mjs');
  add(!ci && parity, 'test:source-build', 'test:canvas-motion');
  add(!ci && performance, 'perf:canvas');
  return { jobs, checks: uniqueChecks(checks) };
}
