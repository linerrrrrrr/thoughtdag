import { cards } from '../catalog';
import { controlSelector, elementLabel, elementTitle } from './element-info';
import { selectionFillRegion, selectionPartKey, selectionPartsSelector, selectionRegionTitle } from './selection-surfaces';
import { chromeCardKey, chromeInspectionTarget, chromeInspectionTitle, chromeObjectSelector, chromeOverlaySelector } from './canvas-chrome';
import { graphInspectionChildren, graphInspectionKey, graphInspectionParent, graphInspectionTarget, graphInspectionTitle, graphObjectSelector } from './graph-ownership';
import { contentPartTitle, hasReadableText, isSemanticPart, namedPartTitle, productPageTitle, renderedChildren, renderedParent } from './semantic-parts';

const aliases: Record<string,string> = { DraftExecutionPicker:'source-picker', CanvasSettingSwitch:'setting-switch' };
const dockedPanels = Object.entries(cards).flatMap(([key,card]) => {
  const dock = card.placement?.dock;
  return dock ? [{key, ...dock}] : [];
});
export const dockedPanelSelector = dockedPanels.map(panel => panel.selector).join(',');
const objectRoots = Object.values(cards).filter(card => card.ownsWhitespace && card.selector);
export const objectRootSelector = objectRoots.map(card => card.selector).join(',');
const canvasPane = '.react-flow[data-type-surface="canvas-viewport"] .react-flow__pane';

// A toolbar trigger or a portalled menu may have the same React owner as the
// open card. Only the mounted panel and its DOM contents occupy the dock.
export function dockedPanelAt(target: Element) {
  const element = target.closest(dockedPanelSelector);
  if (!element) return;
  const panel = dockedPanels.find(panel => element.matches(panel.selector));
  return panel && {...panel, element};
}

const selectors: [string,string][] = [
  ...dockedPanels.map(({selector,key}): [string,string] => [selector,key]),
  ['[data-inspector-product]', 'App'],
  ['[data-draft-model-source]', 'source-row'],
  ['[data-node-execution-option]', 'source-picker'],
  ['[data-node-header-menu],[data-node-header-delete]', 'NodeHeaderActions'],
  [canvasPane, 'Canvas'],
  ['.canvas-library-nav', 'CanvasLibraryNavigation'],
  ['.canvas-pannable-minimap', 'CanvasMiniMap'],
  ['[data-content-palette]', 'ContentPalette'],
  ['[data-edge-annotation]', 'LabelLayer'],
  ['[data-palette-drag-preview]', 'PaletteDragPreview'],
  ['[data-conversation-split]', 'ConversationSplit'],
  ['[data-conversation-split-handle]', 'ResizableConversation'],
  ['[data-pdf-document],[data-pdf-save],[data-pdf-save-status],.pdf-document-toolbar', 'PdfDocumentView'],
  ['.pdf-document-page-wrap','PdfOriginalPage'],
  ['.markdown-body[data-highlight-turn="question"]', 'Markdown'],
  ['.markdown-body[data-highlight-turn="response"]', 'AnswerMarkdown'],
  ['[data-reader-clip-markdown]', 'ReaderSelectionActions'],
  ['[data-reader-rail]', 'ReaderThreadRail'],
  ['[data-clip-overlay]', 'MaterialClipRegion'],
  ['[data-file-menu]', 'ConversationLinkMenu'],
  ['[data-reader-material-picker] [role="menu"],[data-reader-material-picker] .absolute', 'MaterialSwitcherMenu'],
  ['.focus-panel-header-actions [aria-expanded="true"] + .absolute', 'FocusMoreMenu'],
  ['.settings-api:has([data-provider-url]),.settings-page-footer:has([data-provider-save])', 'ProviderConnectionForm'],
];
for (const [key,card] of Object.entries(cards)) if (card.selector) selectors.push([card.selector,key]);
const registeredSelector = selectors.map(([selector]) => selector).join(',');

// These flex rows divide the same header into groups. Keep the actual
// buttons, badges, status text and other leaf elements independently pickable.
const structural = '.node-header-main,.node-header-identity,.node-header-actions,.node-header-author,.node-header-status,[data-draft-model-catalog] > h3,.draft-source-heading,.draft-source-title,.draft-source-divider';
const decoration = '[data-workbench-outline],[data-workbench-pick-surface],[data-workbench-area-surface],style,script,link,defs,title';
const settingsPages: Record<string,string> = {
  general:'WorkspaceGeneralPage', visual:'VisualPreferences', nodes:'WorkspaceNodesPage', edges:'WorkspaceEdgesPage', providers:'WorkspaceProvidersPage',
  office:'OfficeSettings', code:'CodeSettings',
  agents:'WorkspaceAgentsPage', judge:'WorkspaceJudgePage', tools:'WorkspaceToolsPage',
};

function semanticOwner(element:Element) {
  const selectionPart = selectionPartKey(element);
  if (selectionPart) return selectionPart;
  const part = element.getAttribute('data-wb-part');
  if (part && part in cards) return part;
  if (element.matches('[data-settings-panel] .settings-page')) {
    const section = element.closest('[data-settings-panel]')?.querySelector('[data-settings-section][aria-current="page"]');
    return settingsPages[section?.getAttribute('data-settings-section') ?? ''];
  }
  if (element.matches(registeredSelector)) return selectors.find(([selector]) => element.matches(selector))?.[1];
  return chromeCardKey(element);
}

const pathAt = (element:Element) => element.closest('[data-wb-path]')?.getAttribute('data-wb-path')?.split(' ') ?? [];

function stampedKey(el:Element) {
  const stamp = el.getAttribute('data-wb-path');
  if (!stamp) return;
  const name = stamp.slice(stamp.lastIndexOf(' ') + 1).split('@')[0];
  const key = aliases[name] ?? name;
  // These render both an opener and a portalled surface. Their actual
  // registered boxes take precedence over the shared component stamp.
  if (key === 'Canvas' || key === 'App' || key === 'source-picker' || !(key in cards)) return;
  // Split reading can render its children as a fragment. PDF toolbars also
  // mount separate actions into the node header. Only the registered surface
  // represents the whole split or document.
  if (key === 'ConversationSplit' || key === 'PdfDocumentView') return;
  // A fragment can stamp an aria-hidden spacing rule alongside real controls.
  if (el.getAttribute('aria-hidden') === 'true' && !el.textContent?.trim() && !elementLabel(el)) return;
  if (el.getClientRects().length) return key;
}

export interface InspectionLevel {
  element: Element;
  title: string;
  key?: string;
  opener?: boolean;
  position?: string;
}

const diagram = '.react-flow,.react-flow__pane,.react-flow__renderer,.react-flow__viewport,.react-flow__nodes,.react-flow__edges,.react-flow__edgelabel-renderer,.react-flow__background,.react-flow__node[data-id],.react-flow__edge[data-id]';
const semanticRoots = [registeredSelector,selectionPartsSelector,graphObjectSelector,chromeObjectSelector,'[data-wb-path],[data-wb-part],[data-wb-page-scene]'].join(',');
const textHost = 'label,legend,output,summary,h1,h2,h3,h4,h5,h6,pre,code,p,li,mark,[role=img],svg';
const overlaySelector = chromeOverlaySelector;

function pageTitle(el:Element) {
  if (el.localName !== 'html') return;
  const product = productPageTitle(el);
  if (product) return product;
  const example = el.querySelector('.wb-isolated-example[data-example]')?.getAttribute('data-example');
  if (example && cards[example]) return cards[example].title + '目录样例';
}

function levelAt(el:Element):InspectionLevel | undefined {
  if (el.matches(decoration) || el.matches(structural)) return;
  const page = pageTitle(el);
  if (page) return {element:el,title:page};
  if (el.matches(graphObjectSelector)) {
    const title = graphInspectionTitle(el);
    if (title) return {element:el,title,key:graphInspectionKey(el) ?? semanticOwner(el) ?? stampedKey(el)};
  }
  if (el.matches(diagram) && !el.matches(canvasPane)) return;
  const key = semanticOwner(el) ?? stampedKey(el);
  const detail = selectionRegionTitle(el) ?? contentPartTitle(el);
  if (detail) return {element:el,title:detail,key};
  const chromeTitle = chromeInspectionTitle(el);
  if (chromeTitle) return {element:el,title:chromeTitle,key};
  if (key) {
    const card = cards[key];
    const label = !card.ownsWhitespace && el.matches(controlSelector + ',fieldset,[role=group][aria-labelledby]') && elementLabel(el);
    return {element:el,key,title:label && label !== card.title ? card.title + ' · ' + label : card.title};
  }
  if (el.matches('html,body') || el.closest('[hidden],[aria-hidden=true]')) return;
  if (!isSemanticPart(el)) {
    if (!hasReadableText(el) || el.parentElement?.closest(textHost) || el.closest(objectRootSelector)) return;
  }
  return {element:el,title:namedPartTitle(el) ?? elementTitle(el)};
}

// Choose one object per hit. Anonymous layout boxes and decorative SVG
// descendants resolve through the exact same boundaries used for navigation.
export function inspectableTarget(hit:Element):Element {
  const action = hit.closest(controlSelector);
  const proxy = selectionFillRegion(hit) ?? graphInspectionTarget(hit) ?? chromeInspectionTarget(hit);
  if (proxy) return proxy;
  if (action && !action.matches('.react-flow__node,.react-flow__edge')) return action;
  for (let el:Element | null = hit; el; el = renderedParent(el)) {
    const alias = graphInspectionTarget(el);
    if (alias) return alias;
    if (levelAt(el)) return el;
  }
  return hit.ownerDocument.querySelector('[data-example]') ?? hit.ownerDocument.body ?? hit;
}

function containingOverlay(el:Element) {
  return el.closest(overlaySelector);
}

// The page owns detached screen surfaces. The button that opened one remains
// associated with it. It never becomes a containing row in the hierarchy.
function parentOf(el:Element):Element | null {
  if (pageTitle(el)) return null;
  const graphParent = graphInspectionParent(el);
  if (graphParent && graphParent !== el) return graphParent;
  if (el.matches('[data-model-picker-panel]:not([data-model-picker-panel="default"])')) {
    const reader = openedBy(el)?.closest('[data-focus-panel]');
    if (reader) return reader;
  }
  if (el.matches(overlaySelector) && pageTitle(el.ownerDocument.documentElement)) {
    const outer = el.parentElement && containingOverlay(el.parentElement);
    if (outer && levelAt(outer)) return outer;
    return el.ownerDocument.documentElement;
  }
  for (let parent = renderedParent(el); parent; parent = renderedParent(parent)) {
    // React Flow's node, viewport and edge layers can represent the entire
    // grid. Only the pane and a rendered graph object have visible ownership.
    if (levelAt(parent)) return parent;
  }
  return null;
}

export function inspectionPath(target:Element, fallbackTitle?:string) {
  const path:InspectionLevel[] = [];
  const seen = new Set<Element>();
  for (let el:Element | null = inspectableTarget(target); el && !seen.has(el); el = parentOf(el)) {
    seen.add(el);
    path.push(levelAt(el) ?? {element:el,title:fallbackTitle ?? elementTitle(el)});
  }
  path.reverse();
  for (let i=1;i<path.length;i++) {
    const level = path[i];
    if (!level.key && level.title === elementTitle(level.element) && !elementLabel(level.element)) {
      level.title = namedPartTitle(level.element,path[i-1].title) ?? elementTitle(level.element,path[i-1].title);
    }
    const position = directLevels(path[i-1].element).get(level.element)?.position;
    if (position) { level.position = position; level.title += '（' + position + '）'; }
  }
  return path;
}

function openedBy(surface:Element) {
  if (!surface.id) return;
  const controls = surface.ownerDocument.querySelectorAll('[aria-controls~="' + CSS.escape(surface.id) + '"]');
  if (controls.length === 1 && !surface.contains(controls[0])) return controls[0];
}

export function inspectionHierarchy(target:Element) {
  const path = inspectionPath(target);
  const leaf = path[path.length-1].element;
  const related:InspectionLevel[] = [];
  const seen = new Set(path.map(level => level.element));
  const add = (el:Element | null | undefined, opener = false) => {
    if (!el) return;
    const object = inspectableTarget(el);
    if (seen.has(object)) {
      if (opener) {
        const prior = related.find(item => item.element === object);
        if (prior) prior.opener = true;
      }
      return;
    }
    const level = inspectionPath(object).at(-1);
    if (level) { related.push({...level,opener}); seen.add(object); }
  };
  const popup = containingOverlay(leaf);
  // Logical owners are useful when a portal is elsewhere in the document.
  // For ordinary descendants the physical path already supplies the owners.
  if (popup) {
    const doc = leaf.ownerDocument;
    const logical = pathAt(leaf);
    for (const [i,segment] of logical.entries()) {
      const name = segment.split('@')[0];
      const key = aliases[name] ?? name;
      if (!(key in cards) || path.some(level => level.key === key)) continue;
      if (key === 'Canvas') add(doc.querySelector(canvasPane));
      else if (key === 'App') add(doc.querySelector('[data-inspector-product]'));
      else if (key === 'source-picker') add(openedBy(popup)?.closest('[data-wb-path]')?.querySelector('[data-draft-source-picker]'));
      else {
        const root = doc.querySelector('[data-wb-path="' + CSS.escape(logical.slice(0,i+1).join(' ')) + '"]');
        if (root && !popup.contains(root) && root.getClientRects().length) add(root);
      }
    }
    for (let el = popup.parentElement; el; el = el.parentElement) {
      if (el.matches(semanticRoots) && levelAt(el)) add(el);
    }
    add(openedBy(popup),true);
  }
  return {path,related};
}

// Some real targets (row actions, connection ports) paint on hover and already
// receive pointer hits at rest. Include them in area picking and navigation.
export const availableForInspection = (el:Element) => el.checkVisibility({visibilityProperty:true}) &&
    (el.checkVisibility({opacityProperty:true}) || el.ownerDocument.defaultView?.getComputedStyle(el).pointerEvents !== 'none');

// Share the sibling lookup across point, area and hierarchy queries made in
// one turn. Read updated geometry and product contents on the next event.
let families:WeakMap<Element,Map<Element,InspectionLevel>> | undefined;

function directLevels(parent:Element) {
  if (!families) {
    families = new WeakMap();
    queueMicrotask(() => { families = undefined; });
  }
  const cached = families.get(parent);
  if (cached) return cached;
  const children = new Map<Element,InspectionLevel>();
  const add = (el:Element) => {
    if (children.has(el) || parentOf(el) !== parent) return;
    const level = levelAt(el);
    if (level) children.set(el,level);
  };
  function visit(wrapper:Element) {
    for (const el of renderedChildren(wrapper)) {
      if (el.matches(decoration) || el.matches('[hidden]')) continue;
      if (availableForInspection(el) && levelAt(el) && inspectableTarget(el) === el) {
        add(el);
        continue;
      }
      visit(el);
    }
  }
  if (!parent.matches(controlSelector) || parent.matches(diagram)) visit(parent);
  for (const el of graphInspectionChildren(parent)) if (availableForInspection(el)) add(el);
  if (parent.matches('[data-focus-panel]')) {
    for (const el of parent.ownerDocument.querySelectorAll('[data-model-picker-panel]')) {
      if (availableForInspection(el)) add(el);
    }
  }
  if (pageTitle(parent) || parent.matches(overlaySelector)) {
    for (const el of parent.querySelectorAll(overlaySelector)) {
      if (el !== parent && availableForInspection(el) && levelAt(el) && inspectableTarget(el) === el) add(el);
    }
  }
  // User-authored siblings can legitimately contain identical text or the
  // same file name. Disambiguate only within that immediate family.
  const byName = new Map<string,InspectionLevel[]>();
  for (const level of children.values()) {
    const group = byName.get(level.title);
    if (group) group.push(level);
    else byName.set(level.title,[level]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const ordered = group.map(level => ({level,rect:level.element.getBoundingClientRect()}))
      .sort((a,b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    const horizontal = ordered.every(item => Math.abs(item.rect.top - ordered[0].rect.top) < 1);
    if (horizontal) ordered.sort((a,b) => a.rect.left - b.rect.left);
    ordered.forEach(({level},i) => { level.position = (horizontal ? '从左数' : '按行从上数') + '第 ' + (i + 1) + ' 项'; });
  }
  families.set(parent,children);
  return children;
}

export function directInspectionChildren(element:Element) {
  return Array.from(directLevels(inspectableTarget(element)).keys(), child => inspectionPath(child).at(-1)!);
}
