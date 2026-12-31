// The planner has no package dependencies. It runs before npm ci on GitHub.
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const command = name => name.endsWith('.mjs') ? 'node scripts/' + name : scripts[name];
function nodeSteps(name) {
  const steps = command(name)?.split(/\s*&&\s*/);
  return steps?.every(step => step.startsWith('node ')) ? steps : [];
}
// Only opaque runners need explicit coverage. Compare direct Node commands including flags.
const covers = {
  'rules:check': ['visual:check'],
  'test:node-display:ui': ['test:property-detail:ui', 'test:canvas-type-ui', 'test:spacing-ui'],
  build: ['test:property-detail', 'typography:check', 'cursor:check', 'spacing:registry', 'hierarchy:check'],
};

export function uniqueChecks(checks) {
  const selected = new Set(checks);
  const included = new Set([...selected].flatMap(name => covers[name] ?? []));
  const bundled = new Set();
  for (const name of selected) {
    const steps = nodeSteps(name);
    if (steps.length > 1) for (const step of steps) bundled.add(step);
  }
  return [...selected].filter(name => !included.has(name) && !bundled.has(command(name)));
}

const chatMarkdown = /^src\/components\/(?:Markdown|QuestionBubble|ChatHtmlBlock)\.tsx$/;
const sideChatMessage = /^src\/components\/side-chat\/(?:SideChatMessage\.tsx|SideChatBody\.css)$/;
const chatMedia = [
  /^runtime\/(?:chat-media|agents\/codex-tool-activity)\./,
  /^src\/lib\/(?:answer-assets|activity-media|chat-stream|agents\/agent-runtime)\.ts$/,
  /^src\/components\/ui\/(?:ActivityMedia|AgentActivityView|AnswerProgress|ReasoningDisclosure)\./,
];

// These tests need both a mounted product and the interactions around it.
// Keep each file's triggers with its browser registration, including changes
// to its fixtures. A change to the test itself must run that test as well.
const surfaceChecks = {
  'test-component-recipes-ui.mjs': [
    /^DESIGN\.md$/, /^scripts\/(?:design-recipes|check-design-system|fixtures\/(?:component-expectations|interaction-app))\.mjs$/,
    /^src\/(?:components\/(?:ThoughtNode|ContentNode|NodeOverview|ConversationNodeSplit|ConversationSurface|CanvasReading|focus-panel\/FocusPanel)\.|design-system\/typography-)/,
  ],
  'test-codex-approval-ui.mjs': [
    /^src\/components\/(?:ThoughtNode|ConversationSplit|ConversationNodeSplit|ConversationSurface|ui\/(?:CodexApprovalCard|ApprovalCard|ApprovalPrompt))\./,
    /^src\/lib\/(?:agents\/approval-response|anchored-menu|menu-keyboard|use-dismissable-layer)\.ts$/, /^scripts\/fixtures\/control-layout\.mjs$/,
  ],
  'test-agent-activity-ui.mjs': [
    /^src\/components\/(?:ThoughtNode|ConversationSplit|ConversationNodeSplit|ConversationSurface|ui\/(?:AgentActivityView|AgentTrace|ApprovalCard|ApprovalPrompt))\./,
  ],
  'test-chat-media-ui.mjs': [
    ...chatMedia, chatMarkdown, sideChatMessage,
    /^src\/(?:components\/(?:MaterialReader|side-chat\/SideChatBody|focus-panel\/ResponseSection|ThoughtNode)|lib\/(?:html-material|canvas-html-content|canvas-record|viewer|export))\./,
  ],
  'test-activity-images-ui.mjs': [...chatMedia, chatMarkdown, /^src\/components\/(?:AttachmentMenu|QuestionAttachmentDialog)\./],
  'test-codex-visual-ui.mjs': [chatMarkdown, /^src\/(?:lib\/codex-visual|components\/CodexVisual)/],
  'test-node-content-height-ui.mjs': [
    /^src\/components\/(?:ThoughtNode|ConversationSplit|ConversationNodeSplit|ConversationSurface|NodeResizeControls)\./,
    /^src\/lib\/(?:node-(?:content-height|measurement|geometry)|use-stable-node-view-height)\.ts$/,
  ],
  'test-conversation-content-fit-ui.mjs': [
    /^src\/components\/(?:ThoughtNode|ConversationSplit|ConversationNodeSplit|ConversationSurface|NodeMetadataEditor|NodeHighlightsSection)\./,
    /^src\/lib\/(?:node-content-height|node-geometry)\.ts$/,
  ],
  'test-page-scroll-chain-ui.mjs': [
    /^src\/components\/(?:ConversationSplit|ConversationNodeSplit|ConversationSurface|focus-panel\/(?:FocusPanel|index))\./,
    /^src\/lib\/(?:app-zoom|ui-scale|.*scroll.*)\.ts$/,
  ],
  'test-reader-markdown-edit-ui.mjs': [
    /^src\/components\/(?:ContentNode|MaterialReader|ReaderContent|MarkdownEditor|CanvasReading|MarkdownNode|MarkdownMaterial|focus-panel\/FocusPanel)\./,
    /^src\/lib\/(?:use-(?:session-draft|inline-edit-dismiss|dismissable-layer)|node-draft-key)\.ts$/,
    /^scripts\/fixtures\/(?:node-header-actions|canvas-camera|editor-presentation)\.mjs$/,
  ],
  'test-frame-settings-ui.mjs': [
    /^src\/(?:components\/(?:FrameNode|SelectionToolbar|FrameSettings|SelectionRegion)|lib\/(?:frame-|frames|use-node-selection-click|use-canvas-marquee|canvas-selection))/,
    /^scripts\/fixtures\/(?:isolated-canvas-page|canvas-model-picker)\.mjs$/,
  ],
  'test-canvas-state-scope-ui.mjs': [
    /^src\/components\/(?:NodeConnectionHandles|NodeResizeControls|SelectionRegion|SelectionResizeControls|OverviewRuler|MindMapTopic|CanvasAlignmentGuides|TopicLink|TopicBody|ThoughtNode)\./,
    /^src\/lib\/(?:use-canvas-(?:state-attribute|marquee|viewport-styles)|use-dismissable-layer)\.ts$/,
    /^src\/design-system\/scrims\.css$/, /^src\/components\/TaskMonitor\./, /^runtime\/design-system\/cursors\.css$/,
    /^scripts\/fixtures\/interaction-app\.mjs$/,
  ],
  'test-node-resize-ui.mjs': [
    /^src\/components\/(?:NodeResizeControls|SelectionResizeControls|NodeConnectionHandles|NodeOverview|OverviewRuler|SelectionRegion|SelectionSpringPad)\./,
    /^src\/lib\/(?:node-geometry|canvas-(?:resize|geometry)|resize-controls|selection-(?:port-hits|size-pad)|use-canvas-state-attribute)/,
    /^runtime\/design-system\/cursors\.css$/,
  ],
  'test-canvas-alignment-ui.mjs': [
    /^src\/components\/(?:CanvasAlignmentGuides|NodeResizeControls|SelectionResizeControls|MindMapTopic|ContentNode|SelectionSpringPad)\./,
    /^src\/lib\/(?:canvas-(?:alignment|resize|geometry|move)|node-geometry|selection-size-pad|use-canvas-state-attribute)/,
    /^scripts\/fixtures\/(?:interaction-app|drag-surface)\.mjs$/,
  ],
  'test-typography-ui.mjs': [
    /^src\/(?:design-system\/typography-|lib\/(?:app-zoom|ui-scale|canvas-typography)|components\/(?:NodeTokenUsage|ZoomText|Markdown|ConversationSurface)\.)/,
    /^scripts\/fixtures\/screen-font\.mjs$/,
  ],
  'test-conversation-gui-ui.mjs': [
    /^src\/(?:design-system\/MetadataFields|components\/(?:ThoughtNode|NodeMetadataEditor|NodeHighlightsSection|ConversationSurface|focus-panel\/(?:FocusPanel|index)))\./,
    /^src\/lib\/(?:use-session-draft|node-draft-key)\.ts$/, /^scripts\/fixtures\/(?:node-header-actions|control-layout)\.mjs$/,
  ],
  'test-node-details-ui.mjs': [
    /^src\/components\/(?:focus-panel\/|NodeDetailsButton|NodeHeaderControls|NodeContextMenu|ThoughtNode|SelectionToolbar|ConnectionProperties)/,
    /^src\/lib\/(?:anchored-menu|use-dismissable-layer|use-node-selection-click)\.ts$/, /^scripts\/fixtures\/(?:node-header-actions|isolated-canvas-page|canvas-model-picker)\.mjs$/,
  ],
  'test-response-actions-ui.mjs': [
    /^src\/components\/(?:ui\/ResponseActions|focus-panel\/ResponseSection|QuestionBubble|ThoughtNode|ConversationSurface|ConversationSplit)\./,
    /^scripts\/fixtures\/node-header-actions\.mjs$/,
  ],
  'test-action-reveal-ui.mjs': [
    /^src\/components\/(?:Markdown|ProjectSwitcher|QuestionAttachments|PdfDocumentView|focus-panel\/AttachmentsSection|ui\/(?:TimelineOverviewModal|MemoryPage|HighlightsOverviewModal))\./,
    /^scripts\/fixtures\/(?:interaction-app|canvas-camera)\.mjs$/,
  ],
  'test-search-navigation-ui.mjs': [
    /^src\/components\/(?:SearchBar|focus-panel\/index|ui\/NodeMention)\./,
    /^src\/lib\/(?:canvas-node-navigation|canvas-search|option-list|motion|use-canvas-panel-position|use-canvas-tool-card)\.ts$/,
    /^scripts\/fixtures\/(?:interaction-app|canvas-camera)\.mjs$/,
  ],
  'test-node-navigation-ui.mjs': [
    /^src\/components\/(?:ThoughtNode|ContentNode|CanvasControls|ui\/(?:TimelineBar|TimelineOverviewModal)|SearchBar)\./,
    /^src\/lib\/(?:canvas-node-navigation|canvas-tool-layout|option-list|timeline|motion|frames|panel-shift|node-detail|semantic-zoom-state|node-geometry|use-canvas-viewport-styles|ui-scale)\.ts$/,
    /^scripts\/fixtures\/(?:interaction-app|canvas-camera)\.mjs$/,
  ],
  'test-node-content-scroll-ui.mjs': [
    /^src\/components\/(?:LandingPage|ContentNode|FileTextPreview|HtmlMaterialView|CanvasReading|DocumentAttachmentCard|MaterialReader|PdfDocumentView|OfficeDocument)\./,
    /^src\/lib\/(?:content|attachments|node-content-height)\.ts$/, /^scripts\/fixtures\/(?:office-ui-transport|docx-fixture)\.mjs$/,
  ],
  'test-node-size-stability-ui.mjs': [
    /^src\/components\/(?:ContentNode|ThoughtNode|NodeMetadataEditor|NodeResizeControls|ConversationSurface|SelectionToolbar)\./,
    /^src\/(?:design-system\/MetadataFields\.tsx|lib\/(?:node-(?:content-height|measurement|geometry)|use-stable-node-view-height)\.ts|store\/node-measurements\.ts)$/,
  ],
  'test-material-reader-layout-ui.mjs': [
    /^src\/components\/(?:MaterialReader|ReaderContent|ReaderQuestions|CanvasReading|ContentNode|focus-panel\/FocusPanel)/,
    /^src\/lib\/(?:content|use-reader-|canvas-html)/, /^scripts\/fixtures\/original-file-browser\.mjs$/,
  ],
  'test-toolbar-responsive-ui.mjs': [
    /^src\/(?:lib\/(?:use-responsive-canvas-header|use-canvas-tool-card|ui-scale)|components\/(?:CanvasToolbar|CanvasDetailControl|MaterialReader|ui\/WorkspaceSettings))/,
    /^scripts\/fixtures\/canvas-model-picker\.mjs$/,
  ],
  'test-canvas-history-shortcuts-ui.mjs': [
    /^src\/(?:components\/(?:SelectionToolbar|ConnectionProperties|CanvasLayoutPanel|focus-panel\/)|lib\/(?:use-dismissable-layer|use-inline-edit-dismiss|menu-keyboard)|store\/slices\/history)/,
  ],
  'test-node-model-picker-ui.mjs': [
    /^src\/(?:components\/(?:ui\/(?:ModelPicker|NodeExecutionPicker)|NodeInputRegion|QuestionComposerBar)|lib\/(?:anchored-menu|model-sources|node-execution))/,
    /^scripts\/fixtures\/node-picker\.mjs$/,
  ],
  'test-node-input-zoom-ui.mjs': [
    /^src\/components\/(?:NodeInputRegion|QuestionComposerBar|ThoughtNode|NodeOverview|CanvasWheelZoom)\./,
    /^src\/lib\/(?:semantic-zoom|node-detail|canvas-typography)/, /^scripts\/fixtures\/node-drafts\.mjs$/,
  ],
  'test-canvas-detail-ui.mjs': [
    /^src\/components\/(?:CanvasDetailControl|NodeOverview|NodeContextMenu|SelectionToolbar|CanvasWheelZoom)\./,
    /^src\/lib\/(?:semantic-zoom|node-detail|canvas-typography)/, /^scripts\/fixtures\/(?:node-header-actions|canvas-model-picker)\.mjs$/,
  ],
};

// Browser tests that share APP_URL. File and document jobs provision separate
// hosts on GitHub, so only the local runner shares its server with those tests.
const browserChecks = [
  ...Object.keys(surfaceChecks),
  'test-connection-drop-ui.mjs',
  'smoke', 'test-connection-pairs-ui.mjs', 'test:layout-visibility', ...covers['test:node-display:ui'], 'test:design-ui',
  'test-design-composition-ui.mjs', 'test-context-menus-ui.mjs', 'test-toolbar-cards-ui.mjs',
  'test-landing-execution-ui.mjs', 'test-node-execution-ui.mjs',
  'test-focus-panel-scroll-ui.mjs', 'test-node-format-ui.mjs', 'test-file-node-layout-ui.mjs',
  'test-attachment-menu-ui.mjs', 'test-question-draft-surfaces-ui.mjs', 'test-node-input-region-ui.mjs',
  'test-visual-preview-ui.mjs', 'test-overview-canvases-ui.mjs', 'test-ruler-preview-ui.mjs', 'test-project-readme-ui.mjs',
  'test-layer-dismiss-ui.mjs', 'test-edit-dismiss-ui.mjs', 'test-inline-fields-ui.mjs',
  'test-toolbar-states-ui.mjs', 'test-ui-scale-ui.mjs', 'test:visual-states-ui', 'test-visual-spacing-ui.mjs',
  'test-node-height-interactions-ui.mjs', 'test-node-disclosure-ui.mjs', 'test-node-fold-ui.mjs',
  'test-start-node-outline-ui.mjs', 'test-reading-dividers-ui.mjs',
  'test-node-numbers-ui.mjs', 'test-context-sources-ui.mjs', 'test-node-status-ui.mjs', 'test-node-metadata-ui.mjs',
  'test-node-control-zoom.mjs', 'test-node-menu-zoom.mjs', 'test-material-control-zoom.mjs',
  'test-overview-presentation-ui.mjs', 'test-compact-overview-ui.mjs',
  'test-agent-api-connections-ui.mjs', 'test-model-connections-ui.mjs', 'test-status-typography-ui.mjs', 'test-canvas-cursor-ui.mjs',
  'test-mind-map-cursor-ui.mjs', 'test-cursor-states-ui.mjs', 'test-overview-ruler-navigation-ui.mjs', 'test-overview-ruler-ui.mjs',
  'test-highlighter-ui.mjs', 'test-highlight-branches-ui.mjs', 'test-html-highlights-ui.mjs', 'test-pdf-clip-ui.mjs',
  'test-pdf-stacks-ui.mjs', 'test-pdf-text-selection-ui.mjs', 'test-pdf-cjk-selection-ui.mjs', 'test-large-pdf-import-ui.mjs',
  'test-mind-map-body-ui.mjs', 'test-mind-map-gestures-ui.mjs', 'test-canvas-sidebar-camera-ui.mjs',
  'test-reading-ui.mjs', 'test-pdf-reading-dock-ui.mjs', 'test-pdf-reading-layout-ui.mjs', 'test-video-material-ui.mjs',
  'test:topic-research-ui',
  'test:conversation-split-ui', 'test:canvas-file-menu', 'test-stopped-question-ui.mjs',
  'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs', 'test-question-revision-execution-ui.mjs',
  'test-condense-ui.mjs',
  'test-selection-region-ui.mjs', 'test-selection-surface-ui.mjs', 'test-selection-properties-ui.mjs', 'test-node-layer-ui.mjs',
  'test-tooltip-ui.mjs', 'test-canvas-creation-ui.mjs',
  'test-edge-routing-settings-ui.mjs', 'test-canvas-connections-ui.mjs',
];
export const sharedServer = new Set([
  ...browserChecks, 'test:todo-ui', 'test:file-links-ui', 'test-document-viewport-ui.mjs', 'test-pdf-document-ui.mjs', 'test-pdf-freeze-ui.mjs',
]);

// These journeys create their own servers but still follow fixture imports.
const isolatedChecks = {
  'test:background': [/^src\/lib\/ladder(?:-core|-context)?\.ts$/, /^runtime\/(?:chat-media|api-model-adapter)\.mjs$/],
  'test:plan-chat': [/^runtime\/(?:chat-media|plan-chat(?:-accounts)?)\.mjs$/, /^runtime\/agents\/plan-codex\.cjs$/],
  'test:agent-activity': [
    ...chatMedia, /^src\/(?:store\/streaming|lib\/(?:agent-activity|api|direct-llm))\.ts$/, /^server\.mjs$/,
  ],
  'test:codex-chat': [/^runtime\/agents\/codex-chat\.cjs$/, /^src\/lib\/agents\/agent-runtime\.ts$/],
  'test:claude-fork': [/^runtime\/agents\/claude\.cjs$/, /^src\/lib\/agents\/agent-runtime\.ts$/, /^scripts\/fixtures\/claude-fork-cli\.cjs$/],
  'test-canvas-chat-stream-ui.mjs': [
    chatMarkdown, ...chatMedia, /^src\/(?:components\/CanvasChat\.tsx|lib\/(?:canvas-chat(?:-history)?|background-model|api|direct-llm)\.ts)$/,
  ],
  'test:side-cards': [
    sideChatMessage,
    /^DESIGN\.md$/, /^scripts\/(?:design-recipes|check-design-system|fixtures\/component-expectations)\.mjs$/,
    /^src\/lib\/ui-icons\.ts$/, /^src\/components\/side-chat\/(?:SideChat\.css|SideDiscussionEditor\.)/,
    /^src\/lib\/side-cards\//, /^src\/components\/side-chat\/(?:CardWorkspace|card-actions|SideStudio|SideChatBody|SideChatSlot)\./,
    /^src\/lib\/office-document-(?:session|client)\.ts$/, /^runtime\/onlyoffice-service\.mjs$/,
    /^scripts\/test-side-cards-ui\.mjs$/,
  ],
  'test:side-chat': [
    chatMarkdown,
    /^src\/components\/(?:side-chat\/|(?:ThoughtNode|NodeContextMenu)\.tsx$)/, /^src\/lib\/side-(?:chat|discussion)(?:-[\w-]+)?\.ts$/,
    /^scripts\/preview-side-discussion\.mjs$/,
  ],
  'test-web-citations-ui.mjs': [
    /^src\/components\/(?:Markdown|ThoughtNode|focus-panel\/ResponseSection)\.tsx$/,
    /^src\/(?:lib\/(?:rehype-web-citations|web-references)|store\/(?:streaming|slices\/nodes))\.ts$/,
  ],
};

// Follow local imports instead of repeating fixture names in every browser
// journey. The registry still owns eligibility and the local/CI host split.
// Read source only, never import or execute a test while planning.
function browserDependencies() {
  const imports = new Map();
  function fixtures(file) {
    if (imports.has(file)) return imports.get(file);
    const source = new URL('../' + file, import.meta.url);
    const contents = existsSync(source) ? readFileSync(source, 'utf8') : '';
    const found = [];
    for (const [, ref] of contents.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)['"](\.{1,2}\/[\w./-]+\.mjs)['"]/g)) {
      const target = posix.join(posix.dirname(file), ref);
      if (target.startsWith('scripts/fixtures/')) found.push(target);
    }
    imports.set(file, found);
    return found;
  }
  const clients = new Map();
  for (const check of [...sharedServer, ...Object.keys(isolatedChecks)]) {
    const entries = nodeSteps(check).map(step => /^node (scripts\/[\w-]+\.mjs)$/.exec(step)?.[1]).filter(Boolean);
    const dependencies = new Set(entries.flatMap(fixtures));
    for (const file of dependencies) for (const child of fixtures(file)) dependencies.add(child);
    clients.set(check, dependencies);
  }
  return clients;
}
let dependencies;

export function planChecks(paths, { all = false, ci = false } = {}) {
  const files = paths.map(file => file.replaceAll('\\', '/').replace(/^\.\//, ''));
  const hit = (...patterns) => all || files.some(file => patterns.some(pattern => pattern.test(file)));
  const app = hit(/^(?:src\/|runtime\/|desktop\/|public\/|functions\/|dsh\/lib\/|vendor\/design-references\/|server\.mjs$|[^/]+\.html?$)/);
  const tooling = hit(/^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|vite\.config\.ts|scripts\/(?:vite-rendering|source-build[^/]*|source-dependencies)\.[^/]+)$/);
  const shared = tooling || hit(/^index\.html$/, /^src\/(?:App\.tsx|(?:app-entry|main)\.tsx|index\.css|types\.ts|design-system\/(?:(?:typography-[^.]+|editors|controls|disclosures)\.css))$/);
  const controlChecks = hit(/^scripts\/fixtures\/control-layout\.mjs$/);
  const spacingChecks = hit(/^scripts\/fixtures\/(?:visual-spacing|png-pixels)\.mjs$/);
  const forms = shared || hit(/^src\/design-system\/MetadataFields\.tsx$/, /^src\/lib\/reveal-control\.ts$/);
  const motion = hit(/^src\/lib\/motion\.ts$/);
  const canvas = shared || motion || hit(
    /^src\/(?:components\/(?:CanvasControls|ui\/TimelineBar)\.tsx|lib\/(?:canvas-node-navigation|canvas-tool-layout|selection-pad-placement|timeline)\.ts)$/,
    /^src\/(?:components\/(?:SelectionRegion|CanvasAlignmentGuides|MindMapTopic)\.|lib\/use-canvas-(?:state-attribute|marquee)\.ts$)/,
    /^src\/components\/(?:ThoughtNode|ThoughtEdgeView|ContentNode|FrameNode|CanvasWheelZoom|CanvasDetailControl)/,
    /^src\/components\/(?:Conversation(?:Split|Surface|NodeSplit)|Node(?:ConnectionHandles|ResizeControls|InputRegion|Overview)|OverviewRuler|SelectionResizeControls)/,
    /^src\/lib\/(?:.*viewport|semantic-zoom|canvas-(?:zoom|pan|geometry|typography|dimensions|document-culling|move-gesture|resize-gesture))/,
    /^src\/lib\/(?:node-(?:measurement|geometry|content-height)|use-batched-node-internals|edge-(?:path|anchors))/,
    /^src\/store\/(?:node-measurements|slices\/history)/);
  const host = hit(
    /^src\/components\/(?:Document|ContentNode|MaterialReader|AttachmentHost|FileAttachmentHeader|CanvasReading|ReaderContent)/,
    /^src\/lib\/(?:document-|attachments\.|attachment-vault|open-attachment|node-file|managed-document|panel-shift)/);
  const cursorRules = hit(/^runtime\/design-system\/cursors\.css$/, /^scripts\/(?:fixtures\/cursor|check-cursors|test-cursor-(?:registry|gate))\.mjs$/);
  const office = cursorRules || controlChecks || shared || host || hit(
    /^src\/(?:components\/(?:ui\/)?Office|lib\/.*(?:office|docx|xlsx|pptx)|store\/.*(?:office|document)|desktop-bridge\.d\.ts)/i,
    /^runtime\/(?:.*office|storage-lock)/i,
    /^desktop\/(?:main\.js|preload\.js|package.*\.json|scripts\/)/i,
    /^server\.mjs/i,
    /^deploy\/onlyoffice\//i,
    /^scripts\/(?:stage-native-office|fixtures\/(?:office-|canvas-camera\.mjs$)|test-(?:only)?office-)/i,
    /^\.github\/workflows\/office-documents\.yml/i);
  const documents = canvas || host || hit(
    /^src\/(?:components\/(?:Pdf|OfficeDocument|SelectionRegion|focus-panel\/ReadingPanelShell)|lib\/.*(?:document|docx|pdf|reader|freeze|resize|layout)|store\/.*(?:document|canvas|slices\/graph))/i,
    /^scripts\/(?:fixtures\/(?:original-file-browser|docx-fixture|office-ui-transport|document-zoom-pan)|test-(?:document-|pdf-|office-unavailable))/i,
    /^\.github\/workflows\/document-nodes\.yml/i);
  const magnetic = motion || hit(/^src\/lib\/magnetic-sort\//, /^scripts\/magnetic-sort\.test\.ts$/);
  const library = cursorRules || shared || magnetic || hit(
    /^src\/(?:components\/(?:CanvasLibrary|ProjectSwitcher|ProjectUuid)|lib\/.*canvas-library|store\/projects|design-system\/collection-page)/,
    /^scripts\/.*canvas-library/, /^scripts\/fixtures\/(?:visual-spacing|png-pixels)\.mjs$/,
    /^\.github\/workflows\/canvas-library\.yml/);
  const localFiles = tooling || hit(
    /^runtime\/(?:local-file|canvas-file-tree|managed-documents|agents\/(?:canvas-|pi-canvas|pi-files|codex|claude|copilot|pi\.cjs))/,
    /^\.agents\/skills\/thoughtdag-canvas\//,
    /^src\/(?:lib\/(?:local-|agents\/|canvas-files|node-files|managed-document-file|remark-file-citations)|components\/(?:CanvasFile|ConversationLink|Markdown|ui\/AgentActivityView)|desktop-bridge)/,
    /^desktop\/(?:main|preload)\.js/,
    /^scripts\/fixtures\/react-root/, /^scripts\/test-(?:local-|named-canvas-folders|file-links|canvas-file-tree|agent-canvas-)/,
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
  const liveZoom = shared || hit(
    /^src\/components\/(?:CanvasWheelZoom|ThoughtEdgeView|OverviewRuler|MindMapTopic)\./,
    /^src\/lib\/(?:canvas-(?:dimensions|function-styles|typography)|use-canvas-viewport-styles|app-zoom|ui-scale|function-(?:profiles|runtime))\.ts$/);
  // A shared surface or camera change must exercise all three mounted layouts.
  const controlZoom = liveZoom || hit(
    /^src\/design-system\/(?:typography-canvas\.json|NodeMenuIcon\.tsx)$/,
    /^src\/components\/(?:NodeOverview|NodeConnectionLayout|ConversationSurface|ThoughtNode|CanvasReading|NodeHeaderControls|NodeContextMenu|NodeDetailsButton)\./,
    /^src\/lib\/(?:node-content-height|node-shell|node-detail)\./);
  add(controlZoom || hit(/^src\/components\/(?:Node(?:ContextSources|MetadataEditor|HighlightsSection|TokenUsage|InputRegion)|Conversation(?:Split|NodeSplit)|QuestionBubble|TodoNode)\./,
    /^scripts\/(?:test-node-control-zoom|fixtures\/canvas-(?:camera|wheel))\.mjs$/), 'test-node-control-zoom.mjs');
  add(controlZoom || hit(/^src\/components\/(?:ui\/ModelPicker|Question(?:ComposerBar|Attachments)|NodeExecutionPicker)/,
    /^src\/lib\/anchored-menu\.ts$/, /^scripts\/test-node-menu-zoom\.mjs$/), 'test-node-menu-zoom.mjs');
  add(controlZoom || hit(/^src\/components\/(?:ContentNode|FileAttachmentHeader|FileTextPreview|AgentRulesFile|OfficeDocument|DocumentAttachmentCard|DocumentEditPreview|PdfDocumentView|Runnable|MaterialEditor|VideoMaterial|ReadingTools)/,
    /^scripts\/(?:test-material-control-zoom|fixtures\/canvas-(?:camera|wheel))\.mjs$/), 'test-material-control-zoom.mjs');
  const rulerAppearance = hit(/^src\/lib\/(?:ruler-(?:glyph|ports|design|reading|gradient|zoom)|overview-ruler-style)\.ts$/, /^src\/components\/(?:OverviewRuler|RulerSample|CanvasPreferences)\./);
  add(rulerAppearance || hit(/^src\/lib\/overview-ruler-layout\.ts$/, /^scripts\/test-ruler-projection\.mjs$/),
    'test-ruler-projection.mjs', 'test-overview-ruler.mjs');
  add(hit(/^src\/lib\/(?:overview-ruler|ruler-chapters|structure\/(?:model|ruler)|docx-(?:ruler-data|highlight-drafts))\.ts$/,
    /^src\/store\/context-builder\.ts$/, /^scripts\/test-overview-ruler\.mjs$/), 'test-overview-ruler.mjs');
  add(rulerAppearance || hit(/^src\/(?:components\/ui\/(?:RulerDesignPanel|RulerPresetStrip|RulerReadingCurves|VisualWorkspace)\.|lib\/visual-settings\.|visual-entry\.)/,
    /^scripts\/test-ruler-preview-ui\.mjs$/), 'test-ruler-preview-ui.mjs');
  add(rulerAppearance, 'test-overview-ruler-ui.mjs', 'test-overview-ruler-navigation-ui.mjs',
    'test:node-display:ui', 'test-canvas-html-ui.mjs', 'test:canvas-html-dark', 'test:structure', 'test-edge-anchors.mjs');
  add(liveZoom || spacingChecks || hit(/^src\/lib\/(?:overview-ruler(?:-layout)?|use-batched-node-internals)\.ts$/,
    /^scripts\/(?:test-overview-ruler-ui|fixtures\/overview-ruler-spacing)\.mjs$/),
    'test-overview-ruler-ui.mjs');
  add(liveZoom || hit(/^src\/lib\/(?:function-|design-rule-catalog)/, /^scripts\/function-.*\.test\.ts$/), 'test:node-display');
  // These compound suites also exercise a structured reply or its export.
  // Their fixture dependencies are not individual browser check entries.
  const replyMedia = hit(/^(?:runtime|scripts\/fixtures)\/chat-media\.mjs$/, /^src\/lib\/(?:answer-assets|chat-stream)\.ts$/);
  add(replyMedia, 'test:side-cards', 'test:structure');
  add(replyMedia || hit(/^src\/lib\/export\.ts$/), 'test:edge-routing');
  add(replyMedia || magnetic || hit(chatMarkdown, /^src\/lib\/(?:reading\/(?:sources|model)|video)\.ts$/, /^src\/components\/Todo/, /^src\/lib\/(?:use-)?todo[.-]/,
    /^scripts\/(?:test-todo-node-ui|fixtures\/interaction-app)\.mjs$/), 'test:todo-ui');
  // Keep data integrity and the interaction contracts independent of feature suites.
  add(!ci && hit(/^scripts\/(?:acceptance-plan|run-acceptance)/, /^\.github\/workflows\/acceptance\.yml$/), 'test:acceptance');
  const cli = hit(/^cli\/(?:src\/|test\/|package\.json$|server\.json$|LICENSE$)/);
  add(cli && !core, 'lint:cli');
  add(cli, 'test:cli');
  add(core || hit(/^docs\/reference\/(?:rule-coverage|design-acceptance|design-system-audit)\.md$/), 'rules:check');
  add(hit(/^scripts\/rule-coverage.*\.(?:mjs|html)$/, /^package\.json$/), 'test:rules');
  for (const [name, sources] of Object.entries(surfaceChecks)) {
    add(shared || hit(...sources) || files.includes('scripts/' + name), name);
  }
  add(hit(/^src\/(?:App\.tsx|components\/(?:NodeConnectionHandles|NodeInputRegion|ThoughtNode|SelectionResizeControls)\.|lib\/(?:edge-anchors|question-draft|connection-layout-preferences)\.)/,
    /^src\/lib\/use-node-selection-click\.ts$/, /^scripts\/test-connection-drop-ui\.mjs$/), 'test-connection-drop-ui.mjs');
  add(hit(/^src\/(?:lib\/(?:semantic-zoom|node-detail)|components\/(?:NodeOverview|CanvasDetailControl))/,
    /^scripts\/test-semantic-zoom\.mjs$/), 'test-semantic-zoom.mjs');
  // These journeys own isolated servers, downloads or storage middleware.
  const isolatedServer = hit(/^scripts\/fixtures\/vite-test-server\.mjs$/);
  for (const [name, sources] of Object.entries(isolatedChecks)) {
    const steps = nodeSteps(name);
    add(hit(...sources) || files.some(file => steps.includes('node ' + file)), name);
  }
  add(hit(/^src\/(?:lib\/(?:layout|canvas-layout|frames)|store\/slices\/(?:history|llm|nodes))\.ts$/), 'test-side-chat.mjs');
  add(isolatedServer || hit(/^src\/(?:App\.tsx|components\/ui\/ShareDialog\.tsx|lib\/(?:export|viewer(?:-mode)?)\.ts)$/,
    /^scripts\/test-file-sharing-ui\.mjs$/), 'test-file-sharing-ui.mjs');
  add(isolatedServer || hit(/^src\/components\/(?:FunctionCurveEditor|ui\/WindowExitDialog)\./,
    /^src\/lib\/(?:function-|canvas-typography-preferences|disk-storage|persistence)\b/,
    /^runtime\/(?:project-database|browser-storage)\.cjs$/, /^scripts\/(?:test-function-disk-storage-ui|fixtures\/(?:canvas-model-picker|original-file-browser))\.mjs$/),
    'test-function-disk-storage-ui.mjs');
  add(isolatedServer || liveZoom || hit(/^src\/lib\/(?:canvas-html|export\.ts$)/,
    /^scripts\/(?:test-canvas-html-fidelity|fixtures\/(?:node-header-actions|screen-font))\.mjs$/), 'test-canvas-html-fidelity.mjs');
  // The spacing fixture owns its Vite server and records a scale sweep.
  add(liveZoom || hit(/^src\/components\/(?:ThoughtNode|ContentNode|NodeOverview|ConversationSurface)\./,
    /^src\/lib\/(?:semantic-zoom|node-(?:detail|geometry|content-height))/, /^scripts\/test-canvas-zoom-spacing\.mjs$/), 'test-canvas-zoom-spacing.mjs');
  add(core, 'lint', 'build', 'test-browser-storage.mjs', 'test:undo', 'test:backup', 'test-node-deletion.mjs', 'test:turn-context',
    'test-node-geometry.mjs', 'smoke', 'test-question-draft-surfaces-ui.mjs');
  add(hit(/^scripts\/fixtures\/browser-checks\.mjs$/), ...(ci ? browserChecks : sharedServer));
  if (!all && hit(/^scripts\/fixtures\/.*\.mjs$/)) {
    dependencies ??= browserDependencies();
    for (const check of [...(ci ? browserChecks : sharedServer), ...Object.keys(isolatedChecks)]) {
      add(files.some(file => dependencies.get(check)?.has(file)), check);
    }
  }
  add(hit(chatMarkdown, sideChatMessage, /^src\/(?:lib|components)\/structure\//, /^src\/components\/(?:Structure\w+|OverviewRuler|PdfLayerPicker|MaterialReader)\./,
    /^src\/lib\/(?:overview-ruler|ruler-chapters|ruler-heading-navigation)\.ts$/, /^scripts\/test-structure(?:-manager-ui)?\.mjs$/), 'test:structure');
  const materialViews = hit(/^src\/components\/(?:ContentNode|MaterialReader|CanvasReading)\.(?:tsx|css)$/,
    /^src\/lib\/(?:attachment-vault(?:-boot)?|node-file-material)\.ts$/);
  const pdfReading = hit(/^src\/components\/(?:pdf-reading\/|PdfReading\.css$|PdfDocumentView\.)/, /^src\/lib\/reading\//,
    /^scripts\/(?:test-pdf-reading-(?:dock|layout)-ui\.mjs|pdf-(?:journal|activity)\.test\.(?:ts|mjs))$/);
  add(pdfReading || materialViews || hit(/^src\/components\/ReadingTools\.(?:tsx|css)$/,
    /^src\/lib\/(?:use-text-highlighter|export|local-backup|sensitive-scan|normalize-graph|persistence)\.ts$/,
    /^src\/store\/(?:index|types)\.ts$/, /^scripts\/(?:test-reading-ui\.mjs|reading\.test\.ts)$/),
    'test:reading', 'test-reading-ui.mjs');
  add(pdfReading || hit(/^src\/components\/side-chat\//), 'test-pdf-reading-dock-ui.mjs', 'test-pdf-reading-layout-ui.mjs');
  const videoFixture = hit(/^public\/whats-new\/zoom-ladder-zh\.mp4$/);
  const video = materialViews || hit(/^src\/components\/VideoMaterial\.(?:tsx|css)$/, /^src\/lib\/video(?:-storage)?\.ts$/,
    /^scripts\/(?:test-video-material-ui\.mjs|video\.test\.ts)$/);
  add(video || hit(/^src\/lib\/portable-json\.ts$/), 'test:video');
  add(video || videoFixture || hit(/^src\/lib\/(?:reading\/(?:sources|use-reading|range|records|model)|todo-canvas)\.ts$/,
    /^src\/components\/TodoList\.tsx$/), 'test-video-material-ui.mjs');
  add(hit(/^runtime\/(?:project|browser)-storage/, /^src\/lib\/disk-storage/, /^scripts\/test-project-storage-entry/, /^vite\.config\.ts$/),
    'test-project-storage-entry.mjs');
  add(hit(/^scripts\/(?:test-)?dev-vite-server\.mjs$/, /^server\.mjs$/, /^runtime\/plan-chat\.mjs$/), 'test:dev-vite-server');
  const storageBackend = hit(/^runtime\/(?:browser-storage|project-database|storage-library|storage-lock|merge-legacy-storage)\.cjs$/);
  add(storageBackend || hit(/^src\/lib\/(?:disk-storage|persistence)\.ts$/, /^scripts\/test-disk-migration\.mjs$/),
    'test:disk-migration');
  add(storageBackend || hit(/^runtime\/named-canvas-folders\.cjs$/, /^scripts\/(?:migrate-project-data|test-project-data-migration)\.mjs$/),
    'test-project-data-migration.mjs');
  add(hit(/^runtime\/(?:merge-legacy-storage|storage-library|managed-documents|named-canvas-folders)\.cjs$/,
    /^scripts\/test-merge-legacy-storage\.mjs$/), 'test-merge-legacy-storage.mjs');
  add(hit(/^runtime\/zstd-frames\.cjs$/, /^src\/lib\/adapters\/dsh-zstd\.ts$/, /^scripts\/test-zstd-frames\.mjs$/),
    'test:zstd-frames');
  add(hit(/^src\/lib\/(?:topic-snapshot|office-embedded)\.ts$/, /^scripts\/test-topic-snapshot\.mjs$/), 'test-topic-snapshot.mjs');
  add(hit(/^server\.mjs$/, /^runtime\/(?:pdf-extract\.mjs|local-temp\.cjs)$/, /^scripts\/test-pdf-extract\.mjs$/),
    'test-pdf-extract.mjs');
  add(workbench || hit(/^src\/(?:components\/.*\.tsx|design-system\/typography-registry\.json|App\.tsx)$/), 'storybook:check');
  // Structural and recipe checks are independent of the specimen and the product tests.
  add(shared || hit(/^DESIGN\.md$/, /^docs\/reference\/(?:design-acceptance|visual-spacing)\.md$/, /^\.impeccable\/design\.json$/,
    /^src\/(?:.*\.tsx|design-system\/.*\.css|components\/(?:ConversationSurface|CanvasReading|focus-panel\/FocusPanel)\.css|lib\/constants\.ts)$/,
    /^scripts\/(?:(?:check|test)-design-system|check-design-(?:controls|sources)|design-recipes|fixtures\/component-expectations)\.mjs$/), 'test:design');
  add(forms || controlChecks || spacingChecks || hit(/^design-system\.html$/, /^src\/design-system\/(?:StyleGuide|style-guide|main)\./,
    /^scripts\/test-design-system-ui/), 'test:design-ui');
  const gate = hit(/^(?:vite\.config\.ts|package\.json|scripts\/(?:design-registry-vite\.ts|fixtures\/design-registry-gate\.mjs))$/);
  const sourceSnapshot = hit(/^scripts\/check-design-sources\.(?:mjs|d\.mts)$/);
  add(gate || sourceSnapshot || hit(/^scripts\/(?:check|test)-typography(?:-.*)?\.(?:mjs|d\.mts)$/), 'test:typography-gate');
  add(gate || sourceSnapshot || hit(/^scripts\/(?:check-design-controls\.(?:mjs|d\.mts)|test-design-controls-gate\.mjs)$/), 'test:controls-gate');
  add(gate || cursorRules, 'test:cursor-gate');
  add(gate || hit(/^scripts\/(?:check-(?:settings-spacing|spacing-sources)|test-settings-spacing-gate)\.mjs$/), 'test:spacing-gate');
  add(gate || hit(/^scripts\/(?:check-page-hierarchy|test-page-hierarchy-gate)\.mjs$/), 'test:hierarchy-gate');

  const ui = shared || hit(/^src\/(?:components\/|design-system\/|i18n\/)/);
  const visualPolicy = hit(/^scripts\/(?:(?:check-)?visual-states(?:\.data|\.test)?|rule-coverage\.data)\.mjs$/);
  const palette = visualPolicy || hit(/^src\/(?:index\.css|lib\/(?:appearance|ui-icons|content-icons|constants)\.ts)$/,
    /^src\/components\/ConversationSurface\.css$/);
  const visualUI = palette || shared || workbench || hit(/^src\/.*\.(?:css|tsx)$/, /^scripts\/(?:test-visual-(?:catalog|states-ui)|fixtures\/visual-catalog)\./);
  add(visualPolicy || hit(/^package\.json$/), 'test:visual');
  add(visualUI || videoFixture || hit(/^src\/lib\/(?:mentions|option-list)\.ts$/), 'test:visual-catalog');
  add(visualUI, 'test:visual-states-ui');
  add(palette, 'test:design', 'test:design-ui');
  add(palette || spacingChecks || hit(/^runtime\/(?:design-system|status-pages)\//, /^scripts\/test-visual-hosts-ui\.mjs$/), 'test:visual-hosts');
  add(palette || hit(/^src\/lib\/(?:canvas-html|tooltip\.ts$)/, /^scripts\/test-canvas-html-ui\.mjs$/), 'test-canvas-html-ui.mjs', 'test:canvas-html-dark');
  const settings = shared || hit(/^(?:src\/(?:components\/ui\/.*(?:Settings|ConnectionSection)|design-system\/settings-spacing)|scripts\/test-(?:settings-spacing-ui|agent-api-connections-ui))/);
  const cursor = cursorRules || shared || hit(/^(?:scripts\/test-.*cursor|src\/lib\/.*cursor)/);
  add(ui || controlChecks || hit(/^scripts\/test-layout-visibility/), 'test:layout-visibility');
  const layerLayout = shared || controlChecks || hit(/^src\/lib\/(?:use-dismissable-layer|ui-scale|app-zoom)\.ts$/,
    /^scripts\/fixtures\/interaction-app\.mjs$/);
  add(layerLayout || hit(/^src\/components\/(?:Tutorial|ImportChatModal|ui\/(?:BackupDialog|LadderJobCard|HighlightPromptSettings|OfficeCloseDialog|OfficeReviewDialog|OfficeSettings|Toaster|ShareDialog|ReleaseNotesDialog|WhatsNewDialog|WindowExitDialog))\./,
    /^src\/lib\/(?:dialog-layout|reveal-control|feedback-placement|office-document-session|persistence|window-exit)\.ts$/,
    /^scripts\/test-(?:desktop-close|design-composition-ui|window-exit-ui)\.mjs$/), 'test-design-composition-ui.mjs');
  add(hit(/^src\/components\/(?:ui\/(?:OfficeSettings|OfficeCloseDialog|WindowExitDialog|WorkspaceSettings)|OfficeDocumentEditor)\./,
    /^src\/lib\/(?:office-document-(?:session|client)|window-exit)\.ts$/, /^scripts\/fixtures\/(?:canvas-camera|office-document-fixture|canvas-model-picker)\.mjs$/,
    /^scripts\/test-office-settings-ui\.mjs$/), 'test:office-settings-ui');
  const menus = layerLayout || hit(/^src\/lib\/(?:anchored-menu|menu-keyboard)\.ts$/, /^src\/design-system\/overlay-placement\.json$/);
  add(menus || hit(/^src\/components\/(?:NodeContextMenu|ConversationLink|AttachmentMenu|CanvasFile|CanvasLibrary|DocumentActionsMenu|TodoRowActions)/,
    /^scripts\/test-context-menus-ui\.mjs$/), 'test-context-menus-ui.mjs');
  add(menus, 'test-attachment-menu-ui.mjs', 'test:canvas-file-menu', 'test:todo-ui');
  const models = shared || hit(/^src\/lib\/(?:model-sources|node-execution)\./, /^src\/components\/ui\/(?:AnswerModelSettings|ApiConnectionEditor|ApiModelSelection)\./,
    /^scripts\/fixtures\/node-picker\.mjs$/);
  add(models || controlChecks || hit(/^src\/components\/LandingPage\./, /^scripts\/test-landing-execution-ui\.mjs$/), 'test-landing-execution-ui.mjs');
  add(models || hit(/^src\/components\/(?:ThoughtNode|QuestionComposerBar|NodeInputRegion|focus-panel\/QuestionSection)\./,
    /^scripts\/test-node-execution-ui\.mjs$/), 'test-node-execution-ui.mjs');
  add(models || hit(/^src\/components\/(?:CanvasLayoutPanel|SelectionToolbar|TaskMonitor|ui\/.*Settings)\./, /^src\/lib\/use-canvas-tool-card\./,
    /^scripts\/test-toolbar-cards-ui\.mjs$/), 'test-toolbar-cards-ui.mjs');
  add(controlChecks, 'test:prompt-queue', 'test-reader-drag-cursors-ui.mjs');
  const markdownReading = hit(/^src\/(?:components\/MarkdownViewportAnchor\.tsx|lib\/(?:markdown-viewport|viewport-anchor)\.ts)$/);
  add(markdownReading, 'test-reader-markdown-edit-ui.mjs');
  add(markdownReading || forms || controlChecks || spacingChecks || hit(/^src\/components\/(?:focus-panel\/|Node(?:MetadataEditor|HighlightsSection)|Conversation(?:Split|Surface))/,
    /^scripts\/test-focus-panel-scroll-ui\.mjs$/), 'test-focus-panel-scroll-ui.mjs');
  add(shared || controlChecks || hit(/^src\/components\/(?:SelectionToolbar|NodeFormat|ui\/PropertySettingsFields)\./,
    /^scripts\/test-node-format-ui\.mjs$/), 'test-node-format-ui.mjs');
  add(shared || controlChecks || hit(/^src\/components\/(?:AttachmentHost|FileAttachmentHeader|DocumentActionsMenu|ContentNode|StructureEntry)\./,
    /^scripts\/test-file-node-layout-ui\.mjs$/), 'test-file-node-layout-ui.mjs');
  const dismiss = hit(/^src\/lib\/use-(?:dismissable-layer|inline-edit-dismiss|session-draft)\.ts$/);
  add(dismiss || shared || hit(/^src\/components\/(?:Tutorial|PdfDocumentView|ui\/(?:ConfirmDialog|WorkspaceSettings))\.tsx$/,
    /^scripts\/test-layer-dismiss-ui\.mjs$/), 'test-layer-dismiss-ui.mjs');
  add(dismiss || forms || hit(/^src\/components\/(?:ThoughtNode|NodeMetadataEditor|focus-panel\/(?:Question|Response)Section|ui\/ConfirmDialog)\.tsx$/,
    /^src\/lib\/(?:node-draft-key|question-draft|use-question-execution-draft)\.ts$/, /^scripts\/test-edit-dismiss-ui\.mjs$/), 'test-edit-dismiss-ui.mjs');
  add(dismiss || shared || hit(/^src\/components\/(?:FrameNode|ContentNode|ProjectSwitcher)\.tsx$/, /^src\/lib\/use-markdown-draft\.ts$/,
    /^scripts\/test-inline-fields-ui\.mjs$/), 'test-inline-fields-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|index\.css|lib\/(?:canvas-tool-card-store|use-canvas-tool-card|use-responsive-canvas-header)\.ts)$/,
    /^src\/components\/(?:CanvasToolbarOverflowAction|CanvasLayoutPanel|CanvasDetailControl|CanvasChat)\./,
    /^src\/(?:components\/ui\/(?:AgentToolSettings|AgentPermissionChip|AgentConnectionSection)\.|design-system\/disclosures\.css$)/,
    /^scripts\/test-toolbar-states-ui\.mjs$/), 'test-toolbar-states-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|index\.css|components\/CanvasControls\.tsx|lib\/(?:app-zoom|ui-scale|canvas-tool-layout)\.ts)$/, /^scripts\/test-ui-scale-ui\.mjs$/), 'test-ui-scale-ui.mjs');
  const placement = hit(/^src\/lib\/(?:layout|frames|graph|node-content-height)\.ts$/, /^benchmark\/canvases\/inputs\//);
  add(placement || hit(/^scripts\/test-layout\.mjs$/), 'test:layout');
  add(placement || hit(/^src\/lib\/(?:canvas-(?:alignment|geometry|resize|move)|node-geometry)/,
    /^scripts\/test-canvas-alignment\.mjs$/), 'test-canvas-alignment.mjs');
  add(placement || hit(/^src\/(?:lib\/arrange-selection|components\/SelectionArrangeMenu|store\/slices\/nodes)\./,
    /^scripts\/test-arrange-selection\.mjs$/), 'test-arrange-selection.mjs');
  add(placement || hit(/^src\/(?:components\/Frame|lib\/(?:frame-|canvas-selection)|store\/slices\/nodes\.)/,
    /^scripts\/test-frame-settings\.mjs$/), 'test-frame-settings.mjs');
  add(placement || hit(/^src\/lib\/(?:canvas-layout|layout-)[^/]*\.ts$/, /^src\/components\/CanvasLayout/,
    /^scripts\/test-canvas-layout\.mjs$/), 'test-canvas-layout.mjs');
  // These suites own a mock stream, queue runtime or isolated disk profile.
  add(markdownReading || hit(/^src\/components\/(?:Markdown|ConversationSplit|ThoughtNode|focus-panel\/ResponseSection|ui\/AnswerProgress)\.tsx$/,
    /^src\/components\/ConversationSurface\.css$/,
    /^src\/(?:lib\/use-stream-follow|store\/streaming)\.ts$/, /^scripts\/test-answer-stream-ui\.mjs$/), 'test:answer-stream-ui');
  const stacking = hit(/^src\/(?:App\.tsx|index\.css|lib\/node-layer\.ts|components\/SelectionArrangeMenu\.tsx)$/,
    /^src\/components\/prompt-queue\/(?:CanvasPromptQueues\.tsx|PromptQueue\.css)$/, /^scripts\/test-node-layer(?:-ui)?\.mjs$/);
  add(stacking, 'test-node-layer.mjs', 'test-node-layer-ui.mjs');
  add(stacking || motion || cursorRules || spacingChecks || hit(/^src\/(?:(?:components|lib)\/prompt-queue\/|store\/prompt-queues\.ts$)/, /^runtime\/agents\/(?:guidance|http)\.cjs$/,
    /^src\/(?:components\/SearchBar\.tsx|lib\/canvas-search\.ts)$/, /^scripts\/test-prompt-queue-(?:ui|runtime)\.mjs$/), 'test:prompt-queue');
  add(hit(/^src\/(?:components\/AgentRulesFile\.tsx|lib\/agents\/canvas-rules\.ts)$/, /^scripts\/test-agent-rules-ui\.mjs$/), 'test:agent-rules');
  add(shared || motion || hit(/^src\/components\/(?:CanvasCreationMenu|CanvasControls|ContentNode|ui\/(?:CodeSettings|SettingsNavigation))\.tsx$/,
    /^src\/lib\/(?:runnable-preferences|content|content-icons|menu-keyboard|canvas-insertion|canvas-tool-layout)\.ts$/,
    /^scripts\/test-canvas-creation-ui/), 'test-canvas-creation-ui.mjs');
  const spacing = hit(/^scripts\/(?:check-settings-spacing|run-spacing-validation|fixtures\/(?:visual-spacing|png-pixels))\.mjs$/);
  add(settings || spacing || hit(/^src\/components\/(?:EdgeRoutingControls|CanvasLayoutPanel|ConnectionLayoutControls|FunctionCurveEditor|PropertyOverviewMap)\./),
    'test:spacing-ui');
  const conversationSpacing = forms || hit(
    /^scripts\/fixtures\/conversation-spacing\.mjs$/,
    /^src\/components\/(?:NodeMetadataEditor|NodeHighlightsSection|NodeOverview|TodoNode|QuestionComposerBar)\./,
    /^src\/components\/(?:ThoughtNode|ConversationSurface|ConversationNodeSplit|ConversationSplit|CanvasReading|Markdown|QuestionAttachments|QuestionBubble)\./,
    /^src\/components\/ui\/(?:ResponseActions|AnswerProgress|ToolProgressLine|AgentTrace|ApprovalCard|ApprovalPrompt|ReasoningDisclosure|AgentActivityView)\./,
    /^src\/components\/focus-panel\/(?:index|ReadingPanelShell|FocusPanel|QuestionSection|ResponseSection)\./,
    /^src\/components\/prompt-queue\/(?:GuidanceBubbles|PromptQueue)\./);
  add(settings || spacing || conversationSpacing || hit(/^DESIGN\.md$/, /^scripts\/(?:design-recipes|check-design-system|fixtures\/component-expectations)\.mjs$/,
    /^scripts\/(?:test-visual-spacing-ui|fixtures\/surface-spacing)\.mjs$/,
    /^src\/components\/(?:EdgeRoutingControls|CanvasLayoutPanel|LandingPage|Tutorial)\./,
    /^src\/components\/ui\/(?:OverviewDialog|(?:Highlights|Materials|Timeline)OverviewModal|MemoryManagerModal|BackupDialog|ShareDialog|ReleaseNotesDialog)\./,
    /^src\/lib\/(?:ui-scale|app-zoom|use-canvas-tool-card)\.ts$/), 'test-visual-spacing-ui.mjs');
  add(settings || controlChecks, 'test-agent-api-connections-ui.mjs');
  add(settings || hit(/^src\/components\/(?:CanvasPreferences|ui\/ProjectReadme)\./, /^scripts\/test-project-readme-ui\.mjs$/,
    /^README(?:_ZH)?\.md$/, /^docs\/(?:hero-demo-(?:en|zh)\.gif|supporters\/support-thoughtdag\.svg)$/), 'test-project-readme-ui.mjs');
  const connections = hit(/^src\/(?:components\/ui\/(?:Api|Agent|AnswerModel|Connection|PlanChat|ModelPicker|NodeExecution)|lib\/(?:agents\/|plan-chat|api-editor|use-(?:connection|models|plan)|model-|runtime-providers|agent-effort))/,
    /^runtime\/(?:api-model-|plan-chat|copilot-accounts|agents\/(?:api-connection|copilot|plan-codex|pi|codex|http))/,
    /^scripts\/test-(?:agent-api-connection|copilot-connections|model-connections|agent-effort)/);
  add(connections, 'test-agent-api-connection.mjs', 'test-copilot-connections.mjs', 'test-agent-effort.mjs');
  add(hit(/^runtime\/chat-media\.mjs$/, /^scripts\/fixtures\/chat-media\.mjs$/), 'test-copilot-connections.mjs');
  add(settings || connections, 'test-model-connections-ui.mjs');
  add(hit(/^src\/(?:components\/ui\/OverviewCanvas|lib\/(?:overview-canvases|overview-export|visual-|viewer-mode|magnetic-sort\/|canvas-library-preview)|visual-entry\.)/,
    /^scripts\/(?:test-overview-(?:canvases-ui|export)|overview-canvases\.test)\.mjs$/, /^scripts\/canvas-demo\/scene-store/),
    'test:overview-canvases', 'test-overview-canvases-ui.mjs');
  add(hit(/^scripts\/canvas-demo\/(?:app\.jsx|conversation\.js|controls\.js|scrollbars\.json|shell\.html|(?:live|render|scene-store|verify)\.mjs)$/,
    /^scripts\/test-canvas-demo-ui\.mjs$/), 'test-canvas-demo-ui.mjs');
  add(settings || hit(/^src\/(?:components\/(?:ui\/Visual(?:Preferences|Workspace)|CanvasPreferences)\.|lib\/visual-|visual-entry\.)/,
    /^scripts\/test-visual-preview-ui\.mjs$/), 'test-visual-preview-ui.mjs');
  add(canvas || hit(/^(?:src\/components\/(?:Question|NodeConnection)|scripts\/test-node-input-region)/), 'test-node-input-region-ui.mjs');
  add(shared || hit(/^src\/components\/(?:ThoughtNode|Conversation(?:Surface|NodeSplit)|Node(?:Overview|MetadataEditor|HighlightsSection))\./,
    /^src\/components\/Node(?:ConnectionLayout|ConnectionHandles|InputRegion|ResizeControls)\./,
    /^src\/lib\/(?:graph|edge-edit|node-(?:detail|shell-metrics)|connection-layout-preferences|appearance|semantic-zoom-state)\.ts$/,
    /^src\/lib\/(?:canvas-(?:dimensions|function-styles|typography)|use-canvas-viewport-styles|ui-scale|app-zoom)\.ts$/,
    /^scripts\/(?:test-start-node-outline-ui|fixtures\/(?:canvas-camera|interaction-app|png-pixels))\.mjs$/),
    'test-start-node-outline-ui.mjs');
  add(forms || hit(/^src\/components\/(?:ThoughtNode|ConversationSurface|Node(?:Overview|MetadataEditor|HighlightsSection)|focus-panel\/(?:index|FocusPanel))\./,
    /^src\/(?:design-system\/typography-surfaces\.css|lib\/(?:canvas-(?:dimensions|function-styles|typography)|use-canvas-viewport-styles|appearance|ui-scale|app-zoom)\.ts)$/,
    /^scripts\/(?:test-reading-dividers-ui|fixtures\/(?:canvas-camera|interaction-app|png-pixels))\.mjs$/),
    'test-reading-dividers-ui.mjs');
  add(hit(/^src\/components\/(?:ThoughtNode|TodoNode|NodeContextSources|NodeHeaderControls|NodeOverview|NodeConnectionLayout|ConversationSurface)\./,
    /^src\/lib\/(?:node-numbers|canvas-typography|canvas-html-readonly)\.ts$/, /^scripts\/test-node-numbers-ui\.mjs$/),
    'test-node-numbers-ui.mjs');
  add(liveZoom || hit(/^src\/components\/(?:ThoughtNode|TodoNode|NodeContextSources|NodeInputRegion|NodeConnectionLayout|NodeOverview|ConversationSurface|EdgeInspectorControls)\./,
    /^src\/(?:index\.css|lib\/(?:node-input-sources|context-inspection|edge-edit)\.ts)$/, /^scripts\/test-context-sources-ui\.mjs$/),
    'test-context-sources-ui.mjs');
  add(forms || hit(/^src\/components\/(?:ThoughtNode|NodeHeaderControls|NodeTokenUsage|ConversationSurface|ui\/NodeExecutionPicker)\./,
    /^src\/lib\/(?:model-sources|node-execution)\.ts$/, /^scripts\/test-node-status-ui\.mjs$/), 'test-node-status-ui.mjs');
  add(hit(/^src\/components\/(?:ThoughtNode|NodeMetadataEditor|NodeHighlightsSection|ConversationSurface|focus-panel\/index)\./,
    /^scripts\/test-node-metadata-ui\.mjs$/), 'test-node-metadata-ui.mjs');
  const overview = hit(/^src\/components\/(?:ThoughtNode|NodeOverview|ConversationSurface)\./,
    /^src\/lib\/(?:node-detail|semantic-zoom-state|canvas-typography)\.ts$/);
  add(overview || hit(/^scripts\/test-overview-presentation-ui\.mjs$/), 'test-overview-presentation-ui.mjs');
  add(overview || hit(/^scripts\/test-compact-overview-ui\.mjs$/), 'test-compact-overview-ui.mjs');
  const nodeHeight = forms || hit(/^src\/components\/(?:ThoughtNode|Conversation(?:NodeSplit|Split|Surface)|Node(?:ResizeControls|MetadataEditor|HighlightsSection)|SelectionToolbar)\./,
    /^src\/lib\/(?:node-(?:content-height|geometry)|use-stable-node-view-height)\./, /^scripts\/test-node-height-interactions/);
  add(nodeHeight, 'test-node-height-interactions-ui.mjs');
  add(nodeHeight || controlChecks || spacingChecks || dismiss || hit(/^src\/components\/ui\/(?:ReasoningDisclosure|AgentActivityView)\./,
    /^src\/components\/(?:SelectionInspector|NodeConnectionLayout|NodeOverview)\./,
    /^scripts\/(?:test-node-disclosure-ui|fixtures\/(?:interaction-app|canvas-camera))\.mjs$/), 'test-node-disclosure-ui.mjs');
  add(hit(/^src\/App\.tsx$/, /^src\/components\/(?:ThoughtNode|TodoNode|Node(?:HeaderControls|ContextMenu|Overview|MetadataEditor)|ConversationSurface|CanvasDetailControl)\./,
    /^src\/(?:lib\/(?:node-detail|semantic-zoom-state|use-map-mode)|store\/slices\/(?:nodes|history))\.ts$/,
    /^scripts\/(?:test-node-fold-ui|fixtures\/interaction-app)\.mjs$/), 'test-node-fold-ui.mjs');
  add(cursorRules || canvas || hit(/^(?:src\/design-system\/typography|src\/components\/FunctionCurveEditor|scripts\/test-canvas-type-scale)/), 'test:canvas-type-ui');
  add(hit(/^src\/(?:components\/ui\/(?:CanvasPropertyDetail|PropertyPreview)|lib\/(?:property-detail|property-preview|design-rule))/,
    /^scripts\/(?:test-property-detail|run-property-detail-validation\.mjs$)/), 'test:node-display:ui');
  add(shared || hit(/^(?:runtime\/status-pages|src\/design-system\/typography|scripts\/test-status-typography)/), 'test-status-typography-ui.mjs');
  add(cursor || canvas || hit(/^src\/components\/(?:Selection|NodeResize|CanvasControls)/, /^scripts\/fixtures\/drag-surface\.mjs$/), 'test-canvas-cursor-ui.mjs');
  add(cursor || documents, 'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs');
  const pdfView = shared || hit(/^src\/components\/(?:MaterialReader|PdfDocumentView)\./, /^src\/lib\/pdf-document-cache\.ts$/);
  add(pdfView || cursorRules || hit(/^src\/lib\/(?:pdf-region-clip|use-region-selection)\.ts$/,
    /^scripts\/(?:test-pdf-clip-ui|fixtures\/(?:interaction-app|png-pixels))\.mjs$/),
    'test-pdf-clip-ui.mjs');
  const pdfBrowser = hit(/^scripts\/fixtures\/original-file-browser\.mjs$/);
  const pdfImport = shared || pdfBrowser || hit(/^src\/lib\/(?:attachments|large-pdf-jobs|pdf-(?:document-cache|file-background|file-worker))\.ts$/);
  add(pdfImport || hit(/^src\/lib\/(?:content|document-copy)\.ts$/, /^scripts\/test-large-pdf-import-ui\.mjs$/),
    'test-large-pdf-import-ui.mjs');
  const pdfMarks = pdfView || pdfBrowser || hit(/^src\/lib\/(?:attachment-vault|pdf-(?:annotations|mark|native-highlights))\.ts$/);
  add(pdfMarks || pdfImport || hit(/^src\/components\/PdfLayerPicker\./, /^src\/lib\/(?:overview-ruler|highlight-navigation|node-file-edits)\.ts$/,
    /^scripts\/test-pdf-stacks-ui\.mjs$/), 'test-pdf-stacks-ui.mjs');
  const pdfText = pdfMarks || hit(/^src\/lib\/pdf-text-(?:layout|selection)\.ts$/);
  add(pdfText || hit(/^scripts\/test-pdf-text-selection-ui\.mjs$/), 'test-pdf-text-selection-ui.mjs');
  add(pdfText || hit(/^scripts\/test-pdf-cjk-selection-ui\.mjs$/), 'test-pdf-cjk-selection-ui.mjs');
  const condense = hit(/^src\/lib\/(?:condense(?:-copy|-guard)?|node-copy|normalize-graph|canvas-search|node-geometry|content-icons)\.ts$/,
    /^src\/(?:App|components\/(?:ui\/CondenseDialog|ThoughtNode))\.tsx$/, /^scripts\/test-(?:condense-ui|conversation-normalization)\.mjs$/);
  add(condense, 'test-condense-ui.mjs', 'test-conversation-normalization.mjs');
  add(hit(/^src\/lib\/(?:node-copy|condense-copy)\.ts$/, /^src\/store\/slices\/nodes\.ts$/,
    /^scripts\/test-selection-operations\.mjs$/), 'test-selection-operations.mjs');
  add(hit(/^src\/components\/ui\/CondenseDialog\.tsx$/), 'test-reader-drag-cursors-ui.mjs');
  add(cursorRules || hit(/^src\/lib\/use-text-highlighter/, /^scripts\/test-highlighter-ui/), 'test-highlighter-ui.mjs');
  add(pdfMarks || hit(/^src\/components\/(?:NodeHighlightsSection|HighlightBranchLink|PdfHighlightList|OverviewRuler)\./,
    /^src\/lib\/(?:use-highlight-list|pdf-highlight-index|overview-ruler|highlight-navigation)\.ts$/,
    /^scripts\/test-highlight-branches-ui\.mjs$/), 'test-highlight-branches-ui.mjs');
  add(cursorRules || hit(/^src\/(?:components\/HtmlMaterialView|lib\/html-(?:material|highlights))/, /^scripts\/test-html-highlights-ui/),
    'test-html-highlights-ui.mjs');
  add(!ci && cursorRules, 'test-pdf-document-ui.mjs');
  const topicActions = hit(/^src\/(?:components\/(?:MindMap|TopicLink|NodeConnectionHandles|NodeResizeControls)|lib\/(?:mind-map(?:\.|-(?:links|layout|drop|preview|geometry))|use-topic-viewport))/);
  const research = hit(/^src\/(?:lib\/(?:research\/|agents\/(?:mind-map-tools|canvas-node-tools|agent-runtime)\.ts)|components\/ResearchPanel\.)/,
    /^runtime\/agents\/canvas-tools\.cjs$/, /^scripts\/(?:test-)?topic-research[.-]/, /^scripts\/fixtures\/research-tools\.mjs$/);
  add(research || topicActions || hit(/^src\/lib\/normalize-graph\.ts$/), 'test:topic-research', 'test:topic-research-ui');
  add(research && !ci, 'test:agent-canvas-nodes');
  add(hit(/^src\/lib\/agents\/(?:canvas-paragraphs|office-)/, /^scripts\/test-office-agent\.mjs$/,
    /^runtime\/status-pages\/native-office-bridge\.js$/), 'test:office-agent');
  add(cursor || topicActions || hit(/^src\/lib\/mind-map/), 'test-mind-map-cursor-ui.mjs');
  add(topicActions || hit(/^src\/(?:App\.tsx|store\/slices\/nodes\.ts)$/, /^scripts\/test-mind-map-gestures-ui/),
    'test-mind-map-gestures-ui.mjs');
  add(liveZoom || topicActions || hit(/^scripts\/test-native-mind-map/), 'test-native-mind-map.mjs');
  add(hit(/^src\/(?:components\/TopicBody|lib\/(?:canvas-sidebar-camera|use-canvas-panel-position|use-topic-viewport))/,
    /^scripts\/test-canvas-sidebar-camera-ui/), 'test-canvas-sidebar-camera-ui.mjs');
  add(hit(/^src\/(?:components\/(?:TopicBody|MindMap|NodeResizeControls|Markdown)|lib\/mind-map)/,
    /^scripts\/test-mind-map-body-ui/), 'test-mind-map-body-ui.mjs');
  add(cursor || hit(/^src\/components\/(?:ConversationLink|Markdown|ui\/ActivityMedia|EdgeInspector|PdfDocument|QuestionBubble)/), 'test-cursor-states-ui.mjs');
  add(cursorRules || hit(/^src\/components\/OverviewRuler/, /^scripts\/test-overview-ruler-navigation/), 'test-overview-ruler-navigation-ui.mjs');
  const fileMenu = hit(/^src\/components\/(?:CanvasFilesPanel|CanvasFileMenu)/, /^src\/lib\/use-explorer-paste\./);
  add(cursorRules || fileMenu || hit(/^scripts\/test-canvas-file-menu/), 'test:canvas-file-menu');
  add(fileMenu || hit(/^src\/components\/(?:FolderNode|FolderExplorer|LinkedFolderTree|CanvasFilesResize|CanvasFileTreeControls)/,
    /^src\/lib\/(?:folder-actions|canvas-files|clipboard-files|explorer-import|managed-document-file|agents\/canvas-settings)/,
    /^runtime\/(?:browser-storage|canvas-file-tree|managed-documents|local-files)\.cjs$/, /^scripts\/test-folder-node-ui/), 'test-folder-node-ui.mjs');
  add(hit(/^runtime\/agents\/(?:canvas-files|pi-files|pi|claude|copilot|codex)\./, /^scripts\/test-agent-workspaces/,
    /^src\/lib\/agents\/(?:canvas-file-tools|canvas-node-tools|agent-runtime|node-file-context)\./), 'test-agent-workspaces.mjs');
  add(hit(/^runtime\/agents\/(?:canvas-files|pi-files)\./, /^src\/lib\/agents\/canvas-file-tools\./),
    'test-folder-node-ui.mjs', 'test:explicit-context');
  add(hit(/^scripts\/test-folder-roots\.mjs$/), 'test-browser-storage.mjs');
  add(!ci && hit(/^desktop\/(?:main|preload)\.js$/, /^scripts\/test-folder-preload\.mjs$/), 'test-folder-preload.mjs');
  add(cursorRules || hit(/^src\/components\/(?:ui\/ModelPicker|QuestionCodeBlocks\.)/, /^scripts\/test-stopped-question/), 'test-stopped-question-ui.mjs');
  add(cursorRules || hit(/^src\/components\/Conversation(?:Split|NodeSplit|Surface)/, /^scripts\/test-conversation-split/), 'test:conversation-split-ui');
  add(cursorRules || canvas || hit(/^(?:src\/(?:lib\/canvas-html|components\/(?:Html|Markdown))|scripts\/test-canvas-html)/), 'test-canvas-html-ui.mjs');
  add(hit(/^(?:src\/(?:components\/.*Attachment|lib\/attachment-actions)|scripts\/test-attachment-menu)/), 'test-attachment-menu-ui.mjs');
  add(hit(/^src\/(?:components\/Html(?:AppPreview|MaterialView)|lib\/html-material)/,
    /^scripts\/test-html-report/), 'test-html-report-ui.mjs');
  add(hit(/^src\/(?:lib\/(?:context-|agents\/|node-execution)|store\/(?:context-builder|streaming|slices\/(?:llm|replay)))/,
    /^(?:server\.mjs|runtime\/(?:api-model-(?:sources|adapter)|chat-media)|dsh\/lib\/index|functions\/api\/|scripts\/fixtures\/(?:packaged-harness|chat-media))/,
    /^src\/lib\/adapters\/(?:shared|turn-media|(?:claude-code|codex|pi|dsh)-session)\.ts$/,
    /^scripts\/test-(?:turn-context|explicit-context|harness-routing|codex-native-history|api-model-sources)/), 'test:explicit-context');
  add(hit(/^src\/(?:lib\/node-execution|components\/(?:focus-panel\/QuestionSection|NodeInputRegion)|store\/slices\/(?:llm|replay))/,
    /^scripts\/test-question-revision-execution/), 'test-question-revision-execution-ui.mjs');
  add(cursorRules || hit(/^src\/(?:components\/Selection|lib\/(?:canvas-selection|canvas-tool-layout|selection-pad-placement|use-canvas-(?:state-attribute|marquee)|use-node-selection-click))/,
    /^scripts\/test-(?:canvas-selection|selection-(?:surface|region))/),
    'test-canvas-selection.mjs', 'test-selection-region-ui.mjs', 'test-selection-surface-ui.mjs');
  add(cursorRules || hit(/^src\/components\/Selection(?:Inspector|SpringPad|ResizeControls)/,
    /^src\/lib\/(?:node-geometry|canvas-resize-gesture|selection-size-pad)/,
    /^scripts\/test-selection-properties/), 'test-selection-properties-ui.mjs');
  add(hit(/^src\/(?:App\.tsx|lib\/(?:edge-|graph\.|mind-map(?:\.|-links))|store\/slices\/nodes\.|components\/(?:ContentNode|NodeConnectionHandles|ConnectionProperties|TopicLink))/,
    /^scripts\/test-connection-pairs/), 'test-connection-pairs-ui.mjs');
  add(hit(/^src\/components\/(?:ConversationSplit|ConversationNodeSplit|SearchBar)\./, /^src\/components\/ui\/GlobalTooltip/, /^src\/lib\/tooltip\.ts$/, /^scripts\/test-tooltip-/), 'test-tooltip-ui.mjs');
  add(hit(/^(?:src\/(?:lib\/.*deletion|store\/.*(?:graph|deletion)|components\/NodeContextMenu)|scripts\/test-node-deletion)/), 'test:node-deletion');
  add(hit(/^(?:src\/lib\/(?:edge-|arrange-selection)|src\/components\/(?:ThoughtEdgeView|Edge|Connection)|scripts\/test-edge-)/,
    /^src\/store\/(?:context-builder|slices\/(?:attachments|llm))\.ts$/, /^scripts\/test-(?:bidirectional|reference)-context\.mjs$/), 'test:edge-routing');
  add(hit(/^src\/components\/(?:Edge(?:RoutingControls|CurvePreview|AvoidancePreview)|CanvasLayout(?:Choices|Panel)|CanvasSettingSwitch|ui\/WorkspaceSettings)\./,
    /^src\/lib\/edge-(?:routing-|path|anchors|port-selection)/, /^scripts\/(?:test-edge-routing-settings-ui|fixtures\/edge-path-assertions)/),
    'test-edge-routing-settings-ui.mjs');
  add(hit(/^scripts\/(?:test-canvas-connections-ui|fixtures\/edge-path-assertions)/, /^src\/components\/(?:ConnectionProperties|EdgeInspectorControls)\./),
    'test-canvas-connections-ui.mjs');
  add(hit(/^src\/(?:lib\/edge-(?:path|anchors)|components\/(?:ThoughtEdgeView|NodeConnectionHandles))/,
    /^scripts\/test-edge-port-routing/), 'test:edge-routing:ui');
  add(hit(/^src\/(?:App\.tsx|lib\/(?:canvas-insertion|use-node-selection-click|runnable-node)\.ts)$/, /^(?:runtime\/node-run(?:ner|-http)|src\/(?:components\/RunnableNode|lib\/node-run)|scripts\/test-(?:node-runner|runnable-nodes))/), 'test:runnable-nodes');
  add(hit(/^(?:runtime\/node-run-service|scripts\/test-node-run-service)/), 'test:node-run-service');
  add(hit(/^(?:runtime\/(?:managed-notebook|node-run-service|node-jupyter)\.|scripts\/test-managed-notebook\.mjs$)/), 'test:managed-notebook');
  add(hit(/^(?:runtime\/node-jupyter|scripts\/test-jupyter-runtime)/), 'test:jupyter-runtime');
  add(hit(/^(?:src\/lib\/runnable-observer|scripts\/test-runnable-observer)/), 'test:runnable-observer');
  add(hit(/^(?:src\/lib\/runnable-(?:preview|output)|scripts\/runnable-.*\.test)/), 'test:runnable-preview');
  add(cursorRules || hit(/^(?:src\/components\/Runnable(?:Workspace|CodeEditor|EnvironmentPanel)|scripts\/(?:test-|fixtures\/)runnable-workspace)/), 'test:runnable-workspace');
  add(hit(/^scripts\/(?:test-)?canvas-perf-report/), 'test-canvas-perf-report.mjs');

  // The reusable CI jobs own their platform and service setup. Locally run the
  // portable counterparts without provisioning servers or using live accounts.
  add(!ci && localFiles, 'test:local-files', 'test:file-links-ui', 'test:agent-canvas-nodes');
  add(!ci && library, 'test:library-organization', 'test:library-geometry', 'test:hierarchy-ui', 'test:library-magnetic-ui');
  add(!ci && office, 'test:office-documents', 'test:office-deployment', 'test:office-documents-ui');
  add(!ci && hit(/^src\/lib\/agents\/(?:office-(?:tools|reading-query)|canvas-node-tools)\.ts$/, /^runtime\/agents\/canvas-tools\.cjs$/,
    /^src\/lib\/(?:document-highlights|office-document-highlights)\.ts$/, /^scripts\/test-office-(?:agent|reading)\.mjs$/),
    'test-office-reading.mjs', 'test:office-agent');
  add(!ci && documents, 'test-office-highlight-index.mjs');
  add(!ci && documents, 'test-document-viewport-ui.mjs', 'test-pdf-document-ui.mjs', 'test-pdf-freeze-ui.mjs', 'test-document-zoom-pan.mjs');
  add(!ci && parity, 'test:source-build', 'test:canvas-motion');
  add(!ci && performance, 'perf:canvas');
  return { jobs, checks: uniqueChecks(checks) };
}
