import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { useT, fmt } from '../i18n';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useCanvasEditing } from '../lib/canvas-editing';
import { selectionLayerPriority, useDismissableLayer } from '../lib/use-dismissable-layer';
import { SelectionPanelContext, type SelectionDraftBoundary } from '../lib/selection-panel-context';
import type { CanvasSelection } from '../lib/canvas-selection';
import { isImeComposing } from '../utils';
import { handleCanvasPanelKeyDown } from '../lib/canvas-shortcuts';
import SelectionToolbar from './SelectionToolbar';
import { PickedSelectionControl } from './SelectionTargetControl';
import ConnectionProperties from './ConnectionProperties';
import type { ViewportRectGetter } from './SelectionArrangeMenu';

/** Object kinds choose sections; cardinality never chooses another editor. */
export default function SelectionInspector({ selection, getViewportRect, withDetails, visible = true, onClose, onLocateNode }: {
  selection: CanvasSelection;
  getViewportRect: ViewportRectGetter; withDetails: boolean; visible?: boolean; onClose: () => void; onLocateNode: (id: string) => void;
}) {
  const t = useT();
  const { nodes, frames, edges: connections } = selection;
  const nodeCount = nodes.length, frameCount = frames.length;
  const hasSpatialObjects = nodeCount + frameCount > 0;
  const signature = JSON.stringify([nodes, frames, connections].map(objects => objects.map(object => object.id).sort()));
  const [collapse, setCollapse] = useState({ signature, collapsed: false });
  if (signature !== collapse.signature) setCollapse({ signature, collapsed: false });
  const ref = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [signature]);
  const pickRequest = useCanvasEditing(state => state.selectionRegionMode === 'inactive' ? state.propertiesRequest : null);
  const [drafts] = useState(() => new Map<symbol, SelectionDraftBoundary>());
  const position = useCanvasPanelPosition(true, 'selection-properties');
  useDismissableLayer({ open: true, refs: [ref], priority: selectionLayerPriority.properties, dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => {
      const dirty = [...drafts.values()].filter(boundary => boundary.dirty);
      if (dirty.length) dirty.forEach(boundary => boundary.cancel());
      else onClose();
    } });
  // Selection owns this layer even while its presentation is deferred.
  // Editors keep Escape regardless of which React effect registered first.
  if (!visible) return null;
  const edgeScope = connections.length ? fmt(t('selection.edgesSelected'), { n: connections.length }) : '';
  const topics = nodes.filter(node => node.data.mindMap).length;
  const todos = nodes.filter(node => node.data.stepKind === 'todo').length;
  const others = nodeCount - topics - todos;
  const summary = [topics ? fmt(t('selection.mapTopics'), { n: topics }) : '',
    todos ? fmt(t('selection.todoNodes'), { n: todos }) : '',
    others ? fmt(t(topics || todos ? 'selection.contentNodes' : 'selection.nodesSelected'), { n: others }) : '',
    frameCount ? fmt(t('selection.framesSelected'), { n: frameCount }) : '', edgeScope].filter(Boolean).join(' · ');
  const card = <aside ref={ref} className="canvas-tool-panel flex flex-col max-w-full pointer-events-auto" style={{ position: 'relative' }}
    onKeyDown={handleCanvasPanelKeyDown}
    aria-label={t('selection.properties')} data-selection-properties data-selection-toolbar data-with-details={withDetails || undefined}
    data-edge-inspector={connections.length === 1 ? '' : undefined} data-batch-edge-inspector={connections.length > 1 ? '' : undefined}>
    <header className="flex items-start shrink-0 border-b border-line">
      <button type="button" className="min-w-0 flex-1 p-4 py-3 flex items-start gap-2 text-left hover:bg-wash focus-visible:outline-2 focus-visible:outline-accent"
        aria-expanded={!collapse.collapsed} aria-label={t(collapse.collapsed ? 'format.expand' : 'format.collapse')}
        data-node-format-close={!collapse.collapsed ? '' : undefined} data-node-format-reopen={collapse.collapsed ? '' : undefined}
        onClick={() => setCollapse({ signature, collapsed: !collapse.collapsed })}
        onKeyDown={event => { if (isImeComposing(event) && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}>
        <span className="min-w-0 flex-1"><span className="block text-title font-semibold">{t('selection.properties')}</span>
          <span className="block mt-1 text-control text-ink-muted" data-selection-summary>{summary}</span></span>
        {collapse.collapsed ? <ChevronRight size={16} className="shrink-0 mt-1" /> : <ChevronDown size={16} className="shrink-0 mt-1" />}
      </button>
      <button type="button" className="edge-inspector-icon shrink-0 mr-2 mt-2" aria-label={fmt(t('common.closeNamed'), { name: t('selection.properties') })}
        data-selection-properties-close onClick={onClose}><X size={17} /></button>
    </header>
    <SelectionPanelContext.Provider value={drafts}>
      <div ref={scroll} className="min-h-0 overflow-y-auto overscroll-contain" hidden={collapse.collapsed} data-selection-properties-scroll>
        {hasSpatialObjects && <SelectionToolbar selection={selection} getViewportRect={getViewportRect} />}
        {connections.length > 0 && <div className={hasSpatialObjects ? 'border-t border-line' : undefined}>
          {hasSpatialObjects && <h3 className="px-4 pt-3 text-title font-semibold">{edgeScope}</h3>}
          <ConnectionProperties selected={connections} onLocateNode={onLocateNode} />
        </div>}
      </div>
    </SelectionPanelContext.Provider>
  </aside>;
  return <div className="fixed z-20 flex flex-col items-end gap-canvas-inset pointer-events-none" style={position}>
    {pickRequest !== null && <PickedSelectionControl key={pickRequest} selection={selection} />}
    {card}
  </div>;
}
