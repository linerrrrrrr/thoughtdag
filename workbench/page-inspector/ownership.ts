import { cards } from '../catalog';
import { components } from '../registered';
import { selectionFillRegion, selectionPartKey } from './selection-surfaces';

export interface ComponentOwner {
  key: string;
  element: Element;
}

const aliases: Record<string,string> = { DraftExecutionPicker:'source-picker', CanvasSettingSwitch:'setting-switch' };
const dockedPanels = Object.entries(cards).flatMap(([key,card]) => {
  const dock = card.placement?.dock;
  return dock ? [{key, ...dock}] : [];
});
export const dockedPanelSelector = dockedPanels.map(panel => panel.selector).join(',');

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
  ['[data-draft-model-source]', 'source-row'],
  ['[data-node-execution-option]', 'source-picker'],
  ['.draft-model-trigger-anchor [data-model-picker-trigger]', 'model-panel'],
  ['.canvas-library-nav', 'CanvasLibraryNavigation'],
  ['.canvas-pannable-minimap', 'CanvasMiniMap'],
  ['[data-content-palette]', 'ContentPalette'],
  ['[data-edge-annotation]', 'LabelLayer'],
  ['[data-palette-drag-preview]', 'PaletteDragPreview'],
  ['[data-reader-askbar]', 'ReaderSelectionActions'],
  ['[data-reader-rail]', 'ReaderThreadRail'],
  ['[data-clip-overlay]', 'MaterialClipRegion'],
  ['[data-file-menu]', 'ConversationLinkMenu'],
  ['[data-reader-material-picker] [role="menu"],[data-reader-material-picker] .absolute', 'MaterialSwitcherMenu'],
  ['.focus-panel-header-actions [aria-expanded="true"] + .absolute', 'FocusMoreMenu'],
  ['.settings-api:has([data-provider-url]),.settings-page-footer:has([data-provider-save])', 'ProviderConnectionForm'],
];
for (const part of components) if (part.selector) selectors.push([part.selector,part.key]);

// These flex rows divide the same header into groups. Keep the actual
// buttons, badges, status text and other leaf elements independently pickable.
export function pointTarget(element:Element) {
  if (element.matches('.node-header-main,.node-header-identity,.node-header-actions,.node-header-author,.node-header-status')) {
    return element.closest('.thought-node-header') ?? element;
  }
  return selectionFillRegion(element) ?? element;
}
const settingsPages: Record<string,string> = {
  general:'WorkspaceGeneralPage', nodes:'WorkspaceNodesPage', edges:'WorkspaceEdgesPage', providers:'WorkspaceProvidersPage',
  agents:'WorkspaceAgentsPage', judge:'WorkspaceJudgePage', tools:'WorkspaceToolsPage',
};

function semanticOwner(element:Element) {
  const selectionPart = selectionPartKey(element);
  if (selectionPart) return selectionPart;
  const part = element.getAttribute('data-wb-part');
  if (part && part in cards) return part;
  if (element.matches('[data-model-picker-panel]') && element.querySelector('[data-draft-model-list]')) return 'model-panel';
  if (element.matches('[data-settings-panel] .settings-page')) {
    const section = element.closest('[data-settings-panel]')?.querySelector('[data-settings-section][aria-current="page"]');
    return settingsPages[section?.getAttribute('data-settings-section') ?? ''];
  }
  return selectors.find(([selector]) => element.matches(selector))?.[1];
}

const pathAt = (element:Element) => element.closest('[data-wb-path]')?.getAttribute('data-wb-path')?.split(' ') ?? [];

function visibleRoot(element:Element, target:Element) {
  // display:contents and SVG definitions can have registered roots without a box.
  const bounds = element.getBoundingClientRect();
  if (bounds.width || bounds.height) return element;
  return Array.from(element.children).find(child => child.getClientRects().length) ?? target;
}

export function resolveOwners(target:Element): ComponentOwner[] {
  const doc = target.ownerDocument;
  const logical = pathAt(target);
  const physical:Element[] = [];
  for (let el:Element | null=target;el;el=el.parentElement) physical.push(el);
  const candidates: (ComponentOwner & {depth:number})[] = [];

  for (const element of physical) {
    const key = semanticOwner(element);
    if (key) candidates.push({ key,element,depth:pathAt(element).length - .5 });
  }
  for (let i=logical.length-1;i>=0;i--) {
    const name = logical[i].split('@')[0];
    const key = aliases[name] ?? name;
    if (!(key in cards)) continue;
    const prefix = logical.slice(0,i+1).join(' ');
    // Prefer the clicked branch when the same component renders several roots.
    // A portal may put all outer owners elsewhere in this same document.
    const panel = key === 'WorkspaceSettings' ? target.closest('[data-settings-panel]') : null;
    const page = key === 'App' ? doc.querySelector('[data-inspector-product]') : null;
    const root = panel ?? page ?? physical.find(el => el.getAttribute('data-wb-path') === prefix)
      ?? doc.querySelector('[data-wb-path="' + CSS.escape(prefix) + '"]')
      ?? doc.querySelector('[data-wb-path~="' + CSS.escape(logical[i]) + '"]')
      ?? target;
    const selectionPart = selectionPartKey(root);
    if (!selectionPart || selectionPart === key) candidates.push({ key,element:visibleRoot(root,target),depth:i });
  }
  const seen = new Set<string>();
  const owners = candidates.sort((a,b) => b.depth-a.depth).filter(({key}) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({key,element}) => ({key,element}));
  if (!owners.length) {
    // A source document embedded by the reader can contain ordinary HTML with
    // no React nodes. Its nearest registered host is the document renderer.
    try {
      const host = doc.defaultView?.frameElement;
      if (host?.closest('[data-wb-path]')) return resolveOwners(host);
    } catch { /* The browser can restrict the embedded document's origin. */ }
  }
  return owners;
}
