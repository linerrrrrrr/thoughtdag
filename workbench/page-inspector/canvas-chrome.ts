import { cards } from '../catalog';
import { elementLabel } from './element-info';

// Singletons drawn over the graph have their own surface even when their DOM
// is mounted inside the toolbar that opened them. Share the dock registry with
// the directory so newly registered docked cards participate automatically.
const docks = Object.entries(cards).flatMap(([key,card]) =>
  card.placement?.dock ? [{selector:card.placement.dock.selector,key}] : []);

const overlays: {selector:string;key:string}[] = [
  ...docks,
  {selector:'[data-focus-panel]',key:'FocusPanel'},
  {selector:'[data-focus-more-menu]',key:'FocusMoreMenu'},
  {selector:'[data-reader-docked],[data-reader-strip],[data-material-reader] > [role="dialog"]',key:'MaterialReader'},
  {selector:'[data-reader-material-menu]',key:'MaterialSwitcherMenu'},
  {selector:'[data-canvas-library] > [role="dialog"]',key:'CanvasLibrary'},
  {selector:'[data-library-dialog]',key:'CanvasLibraryDialog'},
  {selector:'[data-settings-panel]',key:'WorkspaceSettings'},
  {selector:'[data-node-context-menu]',key:'NodeContextMenu'},
  {selector:'[data-edge-context-menu]',key:'EdgeContextMenu'},
  {selector:'[data-file-menu]',key:'ConversationLinkMenu'},
  {selector:'[data-file-preview]',key:'FilePreview'},
  {selector:'[data-recall-menu]',key:'RecallChip'},
  {selector:'[data-question-attachment-dialog]',key:'QuestionAttachmentDialog'},
  {selector:'[data-condense-dialog]',key:'CondenseDialog'},
  {selector:'[data-share-dialog] > [role="dialog"]',key:'ShareDialog'},
  {selector:'[data-backup-dialog] > [role="dialog"]',key:'BackupDialog'},
  {selector:'[data-materials-overview-dialog] > [role="dialog"]',key:'MaterialsOverviewModal'},
  {selector:'[data-highlights-overview-dialog] > [role="dialog"]',key:'HighlightsOverviewModal'},
  {selector:'[data-timeline-overview-dialog] > [role="dialog"]',key:'TimelineOverviewModal'},
  {selector:'[data-memory-manager] > [role="dialog"]',key:'MemoryManagerModal'},
  {selector:'[data-thought-map] > [role="dialog"]',key:'ThoughtMapDialog'},
  {selector:'[data-release-notes]',key:'ReleaseNotesDialog'},
  {selector:'[data-whats-new]',key:'WhatsNewDialog'},
  {selector:'[data-import-chat-dialog]',key:'ImportChatModal'},
  {selector:'[role="alertdialog"]',key:'ConfirmDialog'},
];

const registered = [
  ...overlays,
  {selector:'.react-flow__controls',key:'CanvasControls'},
  {selector:'.canvas-pannable-minimap',key:'CanvasMiniMap'},
  {selector:'[data-content-palette]',key:'ContentPalette'},
  {selector:'[data-map-dock]',key:'ThoughtMapPill'},
  {selector:'[data-timeline-bar]',key:'TimelineBar'},
  {selector:'[data-selection-target-control]',key:'SelectionTargetControl'},
  {selector:'[data-reader-rail]',key:'ReaderThreadRail'},
  {selector:'[data-reader-askbar]',key:'ReaderSelectionActions'},
  {selector:'[data-waiting-pill]',key:'WaitingPill'},
  {selector:'[data-toaster]',key:'Toaster'},
];

// Product selectors here point to a whole operation or region with a visible
// box. Layout-only wrappers, icon paths and spacing belong to those regions.
const named: [string,string][] = [
  ['[data-canvas-header]','画布顶部工具栏'],
  ['[data-project-switcher]:has([data-model-picker-trigger])','左上角画布与模型切换栏'],
  ['[data-project-switcher]','当前画布工具栏'],
  ['[data-canvas-toolbar-group="project"]','当前画布与文件工具组'],
  ['.canvas-project-button','当前画布切换按钮'],
  ['[data-project-menu]','画布切换菜单'],
  ['[data-canvas-detail-trigger]','画布详略菜单按钮'],
  ['.canvas-model-menu-header','默认模型菜单标题栏'],
  ['.canvas-model-menu-body','默认模型列表'],
  ['[data-top-toolbar].canvas-toolbar-main','画布操作工具栏'],
  ['[data-top-toolbar]:not(.canvas-toolbar-main)','只读画布工具栏'],
  ['[data-canvas-toolbar-group="view"]','画布浏览与布局工具组'],
  ['[data-canvas-toolbar-group="settings"]','设置与更多操作工具组'],
  ['.canvas-toolbar-history','撤销与重做工具组'],
  ['.canvas-toolbar-context','项目操作工具组'],
  ['[data-project-list]','最近画布列表'],
  ['[data-timeline-entries]','时间标尺节点列表'],
  ['.canvas-layout-header','画布布局标题栏'],
  ['.canvas-layout-footer','画布布局操作栏'],
  ['[data-selection-properties-scroll]','选区属性内容区'],
  ['[data-selection-properties] > header','选区属性标题栏'],
  ['.canvas-search-row','画布搜索输入栏'],
  ['[data-canvas-search] ul','画布搜索结果列表'],
  ['[data-chat-heading]','画布问答标题栏'],
  ['[data-chat-turns]','画布问答记录'],
  ['[data-chat-composer]','画布提问区'],
  ['[data-chat-focus]','画布提问范围'],
  ['.focus-panel-header','节点详情标题栏'],
  ['[data-focus-panel] [data-conversation-scroll-page]','节点详情阅读区'],
  ['[data-panel-resize]','节点详情宽度调整手柄'],
  ['[data-reader-heading]','材料阅读工具栏'],
  ['[data-reader-docked]','材料阅读侧栏'],
  ['[data-reader-strip]','材料阅读侧栏折叠条'],
  ['[data-material-reader] > [role="dialog"]','材料阅读对话框'],
  ['[data-reader-body]','材料阅读正文区'],
  ['[data-reader-question-bar]','材料提问栏'],
  ['[data-reader-follow-up-bar]','材料讨论追问栏'],
  ['[data-grown-chips]','材料关联问题列表'],
  ['[data-reader-resize]','材料阅读器宽度调整手柄'],
  ['[data-image-zoom]','图片缩放工具栏'],
  ['.canvas-library-main','画布库内容区'],
  ['.canvas-library-nav','画布库导航栏'],
  ['.canvas-library-path','画布库路径与返回栏'],
  ['.canvas-library-breadcrumb','画布库文件夹路径'],
  ['.canvas-library-titlebar','画布库文件夹标题栏'],
  ['.canvas-library-grid','画布预览列表'],
  ['.canvas-library-nav-header','画布库导航标题栏'],
  ['.settings-page-scroll','设置内容区'],
  ['.settings-page-heading','设置页标题栏'],
  ['.settings-page-footer','设置页操作栏'],
  ['[data-appearance-lighting] > .settings-field-row','界面主题设置项'],
  ['[data-appearance-paper] > .settings-field-row','画布背景设置项'],
  ['[data-diagnostic-tier="1"]','确定问题列表'],
  ['[data-diagnostic-tier="2"]','诊断观察列表'],
  ['[data-artwork-preview="full"]','思维图导出大图预览'],
  ['[data-artwork-preview="thumbnail"]','思维图导出缩略图预览'],
  ['[data-artwork-preview="share"]','思维图发布预览'],
];

const modal = '[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]';
const scrim = ':is(.fixed,[data-type-surface="portal"],[data-material-reader],[data-library-dialog-backdrop]):has(> :is(' + modal + '))';
export const chromeOverlaySelector = [
  ...overlays.map(surface => surface.selector), scrim, modal,
  '[data-model-picker-panel],[data-type-surface="portal"]:is([role=dialog],[role=menu],[role=tooltip]),[data-settings-backdrop],[data-reader-askbar],[data-toaster]',
].join(',');
export const chromeObjectSelector = [
  '[data-canvas-library-card],[data-search-result],[data-search-hit-row]',
  ...registered.map(surface => surface.selector), ...named.map(([selector]) => selector),
  scrim,'[data-project-option],.settings-nav-group,[data-memory-preference],[data-mp-toggle],[data-diagnostic-finding],[data-artwork-setting]',
].join(',');

function registeredKey(el:Element) {
  return registered.find(surface => el.matches(surface.selector))?.key;
}

export function chromeCardKey(el:Element): string | undefined {
  return el.matches(chromeObjectSelector) ? registeredKey(el) : undefined;
}

// MiniMap pans and zooms as one surface. Its SVG is a map projection: the
// painted rectangles and viewport mask have no separate product action.
export function chromeInspectionTarget(el:Element): Element | undefined {
  if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
    return el.closest('.canvas-pannable-minimap') ?? undefined;
  }
}

export function chromeInspectionTitle(el:Element): string | undefined {
  if (!el.matches(chromeObjectSelector)) return;
  const name = named.find(([selector]) => el.matches(selector))?.[1];
  if (name) return name;
  if (el.matches('[data-search-result],[data-search-hit-row]')) {
    const node = el.querySelector('[data-search-result-title]')?.textContent?.trim();
    if (node) return el.hasAttribute('data-search-hit-row') ? '在画布上定位「' + node + '」按钮' : '搜索结果 · ' + node;
  }
  if (el.matches('[data-canvas-library-card]')) {
    const project = el.querySelector('.canvas-library-card-name')?.textContent?.trim();
    if (project) return '画布预览卡 · ' + project;
  }
  if (el.matches('[data-artwork-setting]')) return '思维图' + elementLabel(el) + '设置项';
  if (el.matches('[data-memory-preference]')) return elementLabel(el) + '设置项';
  if (el.matches('[data-mp-toggle]')) return elementLabel(el) + '开关';
  if (el.matches('[data-diagnostic-finding]')) {
    return '诊断结果 ' + el.getAttribute('data-diagnostic-finding') + ' · ' + elementLabel(el);
  }
  if (el.matches('[data-library-dialog],[role="alertdialog"]')) {
    const action = elementLabel(el);
    if (action) return action + '对话框';
  }
  const key = registeredKey(el);
  if (key) return cards[key].title;
  if (el.matches(scrim)) {
    const dialog = el.querySelector(':scope > :is(' + modal + ')')!;
    return (chromeInspectionTitle(dialog) || elementLabel(dialog) || '对话框') + '遮罩';
  }
  if (el.matches('[data-project-option]')) {
    const project = el.querySelector('[data-project-option-name]')?.textContent?.trim()
      || el.querySelector<HTMLInputElement>('[data-project-name-editor]')?.value;
    return project ? '画布选项 · ' + project : '画布选项';
  }
  if (el.matches('.settings-nav-group')) {
    const title = el.querySelector(':scope > h3')?.textContent?.trim();
    if (title) return title + '设置导航组';
  }
}
