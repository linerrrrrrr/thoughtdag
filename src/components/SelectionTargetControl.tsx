import { useRef, useState } from 'react';
import { useStore } from '../store';
import { applyObjectSelection, applyRegionSelection, useCanvasEditing } from '../lib/canvas-editing';
import { regionCandidates, targetIds, type CanvasSelection, type RegionMembers, type SelectionCandidates, type SelectionKind, type SelectionTarget } from '../lib/canvas-selection';
import { useSelectionToolbarPosition } from '../lib/use-selection-toolbar-position';
import { useT, fmt } from '../i18n';

const kinds = ['nodes', 'edges', 'frames'] as const;

function SelectionKinds({ candidates, target, choose, hideEmpty }: {
  candidates: SelectionCandidates; target: SelectionTarget | 'all'; choose: (value: SelectionKind) => void; hideEmpty?: boolean;
}) {
  const t = useT();
  return kinds.map(value => {
    const count = candidates[value].length;
    if (hideEmpty && !count) return null;
    return <button key={value} type="button" className="canvas-toolbar-button"
      data-selection-target={value} aria-pressed={target === value}
      aria-label={fmt(t(value === 'nodes' ? 'selection.nodeCandidates' : value === 'frames' ? 'selection.frameCandidates' : 'selection.edgeCandidates'), { n: count })}
      onClick={() => choose(value)}>
      <span>{t(`selection.${value}`)}</span>
      <span className="tabular-nums" aria-hidden="true">{count}</span>
    </button>;
  });
}

/** Filtering a hand-picked set never captures objects in the gaps between picks. */
export function PickedSelectionControl({ selection }: { selection: CanvasSelection }) {
  const t = useT();
  const [filter, setFilter] = useState<{ picks: RegionMembers; kind: SelectionKind } | null>(null);
  const nodes = useStore(state => filter ? state.nodes : null);
  const edges = useStore(state => filter ? state.edges : null);
  const picked = {
    nodeIds: selection.nodes.map(node => node.id),
    edgeIds: selection.edges.map(edge => edge.id),
    frameIds: selection.frames.map(frame => frame.id),
  };
  const candidates = filter && nodes && edges ? regionCandidates(filter.picks, nodes, edges)
    : { nodes: picked.nodeIds, edges: picked.edgeIds, frames: picked.frameIds };
  const count = kinds.filter(kind => candidates[kind].length).length;
  if (filter && (count < 2 || kinds.some(kind => {
    const expected = kind === filter.kind ? candidates[kind] : [];
    return selection[kind].length !== expected.length || selection[kind].some((item, i) => item.id !== expected[i]);
  }))) {
    setFilter(null);
    return null;
  }
  if (count < 2) return null;
  const choose = (kind: SelectionKind | 'all') => {
    if (kind === (filter?.kind ?? 'all')) return;
    setFilter(kind === 'all' ? null : { picks: filter?.picks ?? picked, kind });
    if (kind === 'all') applyObjectSelection(targetIds(candidates, 'spatial'), candidates.edges);
    else applyRegionSelection(kind, candidates[kind]);
  };
  return <div role="group" aria-label={t('selection.picked')} data-selection-target-control data-picked-selection data-type-surface="canvas-screen-tools"
    className="canvas-toolbar selection-target-toolbar shrink-0">
    <button type="button" className="canvas-toolbar-button" data-selection-target="all" aria-pressed={!filter}
      onClick={() => choose('all')}>{t('selection.allPicked')}</button>
    <SelectionKinds candidates={candidates} target={filter?.kind ?? 'all'} choose={choose} hideEmpty />
  </div>;
}

/** A confirmed marquee owns its object-type choice, including an empty active type. */
export default function SelectionTargetControl({ candidates }: { candidates: SelectionCandidates }) {
  const t = useT();
  const target = useCanvasEditing(state => state.selectionTarget);
  const ref = useRef<HTMLDivElement>(null);
  const visible = candidates.nodes.length + candidates.edges.length + candidates.frames.length > 0;
  const style = useSelectionToolbarPosition(ref, visible);
  const choose = (value: SelectionTarget) => {
    useCanvasEditing.getState().requestProperties();
    if (target === value) return;
    useCanvasEditing.getState().setSelectionTarget(value);
    applyRegionSelection(value, targetIds(candidates, value));
  };
  if (!visible) return null;
  return <div ref={ref} className="canvas-toolbar selection-target-toolbar nodrag nopan nowheel"
    role="group" aria-label={t('selection.target')} data-selection-target-control data-selection-target-docked data-type-surface="canvas-screen-tools"
    style={style} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}>
    <SelectionKinds candidates={candidates} target={target} choose={choose} />
    {(target === 'spatial' || (candidates.nodes.length > 0 && candidates.frames.length > 0)) &&
      <button type="button" className="canvas-toolbar-button" data-selection-target="spatial" aria-pressed={target === 'spatial'}
        onClick={() => choose('spatial')}>{t('selection.nodesAndFrames')}</button>}
  </div>;
}
