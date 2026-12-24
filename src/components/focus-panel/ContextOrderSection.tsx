import { ArrowDown, ArrowUp, Link } from 'lucide-react';
import { useStore } from '../../store';
import { useContextInspection } from '../../lib/context-inspection';
import { chapterReferenceHandle, incomingContextEdges, isFullContextEdge, isSingleNodeReference } from '../../lib/graph';
import { referencedHeading } from '../../lib/node-input-sources';
import { getNodeNameSource } from '../../lib/node-display-name';
import { isViewerMode } from '../../lib/viewer';
import { useT } from '../../i18n';
import type { ThoughtEdge } from '../../types';
import '../NodeContextSources.css';

// The order of a merge's incoming BLOCKS — visible and adjustable only
// where several parents feed one node. Reordering moves whole upstream
// blocks (an entry = one incoming edge = its entire chain); the order of
// nodes INSIDE a single chain is conversational fact and never offered
// here. Changing the order changes the context, so staleness recomputes
// and downstream honestly flags itself.
export default function ContextOrderSection({ nodeId, inspect = false }: { nodeId: string; inspect?: boolean }) {
  const t = useT();
  const edges = useStore((s) => s.edges);
  const nodes = useStore((s) => s.nodes);
  const activeEdgeId = useContextInspection(state => inspect ? state.activeEdgeId : null);
  const inputs = incomingContextEdges(nodeId, edges);
  const incoming = inputs.filter(isFullContextEdge)
    .sort((a, b) => (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
  const references = inspect ? inputs.filter(isSingleNodeReference) : [];
  if (!inspect && incoming.length < 2) return null;

  const labelOf = (edge: ThoughtEdge): string => {
    const n = nodes.find((x) => x.id === edge.source);
    if (!n) return edge.source.slice(0, 8);
    const chapter = chapterReferenceHandle(edge);
    if (chapter) return referencedHeading(n, chapter)?.text ?? t('contextSources.missingHeading');
    return getNodeNameSource(n.data, t('ctx.unnamedNode'));
  };

  const move = (i: number, dir: -1 | 1) => {
    if (isViewerMode) return;
    const j = i + dir;
    if (j < 0 || j >= incoming.length) return;
    const next = [...incoming];
    [next[i], next[j]] = [next[j], next[i]];
    const orderOf = new Map(next.map((e, k) => [e.id, k]));
    const store = useStore.getState();
    store.pushHistory();
    useStore.setState((s) => ({
      edges: s.edges.map((edge) => {
        const order = orderOf.get(edge.id);
        if (order === undefined) return edge;
        const key = edge.target === nodeId ? 'contextOrder' : 'reverseContextOrder';
        return { ...edge, data: { ...edge.data, [key]: order } };
      }),
    }));
    store.pushHistory();
    store.recomputeStaleness();
  };

  const highlight = (edgeId: string | null) => {
    const state = useContextInspection.getState();
    if (inspect && state.targetId === nodeId) state.setActiveEdge(edgeId);
  };
  const sourceRow = (edge: ThoughtEdge, index: number, kind: 'ordered' | 'reference') => (
    <div key={edge.id} className="context-source-row" data-cursor="native" tabIndex={inspect ? 0 : undefined}
      data-context-order-item={kind === 'ordered' ? edge.source : undefined}
      data-context-reference-item={kind === 'reference' ? edge.source : undefined}
      data-context-source-edge={edge.id} data-context-source-active={activeEdgeId === edge.id || undefined}
      onPointerEnter={() => highlight(edge.id)}
      onPointerLeave={() => {
        const focused = document.activeElement?.closest('[data-context-source-edge]');
        highlight(focused?.getAttribute('data-context-source-edge') ?? null);
      }}
      onFocusCapture={() => highlight(edge.id)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) highlight(null); }}>
      <span className="context-source-number" aria-hidden={kind !== 'ordered' || undefined}>
        {kind === 'ordered' ? index + 1 : <Link size={13} strokeWidth={1.75} />}
      </span>
      <span className="context-source-name">{labelOf(edge)}
      </span>
      {kind === 'ordered' && incoming.length > 1 && !isViewerMode && <span className="context-source-actions">
        <button type="button" className="context-source-action" disabled={index === 0}
          onClick={() => move(index, -1)} aria-label={t('panel.ctxOrderUp')} data-ctx-up>
          <ArrowUp size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="context-source-action" disabled={index === incoming.length - 1}
          onClick={() => move(index, 1)} aria-label={t('panel.ctxOrderDown')} data-ctx-down>
          <ArrowDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </span>}
    </div>
  );

  return (
    <div className="context-source-section" data-context-order>
      {incoming.length > 0 && <div className="context-source-group">
        <div className="context-source-group-title">{t('panel.ctxOrder')}</div>
        {incoming.map((edge, index) => sourceRow(edge, index, 'ordered'))}
      </div>}
      {references.length > 0 && <div className="context-source-group">
        <div className="context-source-group-title">{t('contextSources.references')}</div>
        {references.map((edge, index) => sourceRow(edge, index, 'reference'))}
        <p className="context-source-hint">{t(references.some(edge => chapterReferenceHandle(edge))
          ? 'contextSources.headingHint' : 'contextSources.referenceHint')}</p>
      </div>}
    </div>
  );
}
