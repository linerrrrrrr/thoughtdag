import { useRef } from 'react';
import { applyRegionSelection, useCanvasEditing } from '../lib/canvas-editing';
import type { SelectionTarget } from '../lib/canvas-selection';
import { useSelectionToolbarPosition } from '../lib/use-selection-toolbar-position';
import { useT, fmt } from '../i18n';

/** A confirmed marquee owns its object-type choice, including an empty active type. */
export default function SelectionTargetControl({ candidates }: { candidates: Record<SelectionTarget, string[]> }) {
  const t = useT();
  const target = useCanvasEditing(state => state.selectionTarget);
  const ref = useRef<HTMLDivElement>(null);
  const visible = candidates.nodes.length + candidates.edges.length + candidates.frames.length > 0;
  const style = useSelectionToolbarPosition(ref, visible);
  const choose = (value: SelectionTarget) => {
    useCanvasEditing.getState().requestProperties();
    if (target === value) return;
    useCanvasEditing.getState().setSelectionTarget(value);
    applyRegionSelection(value, candidates[value]);
  };
  if (!visible) return null;
  return <div ref={ref} className="canvas-toolbar selection-target-toolbar nodrag nopan nowheel"
    role="group" aria-label={t('selection.target')} data-selection-target-control data-selection-target-docked data-type-surface="canvas-screen-tools"
    style={style} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}>
    {(['nodes', 'edges', 'frames'] as const).map(value => {
      const count = candidates[value].length;
      return <button key={value} type="button" className="canvas-toolbar-button"
        data-selection-target={value} aria-pressed={target === value}
        aria-label={fmt(t(value === 'nodes' ? 'selection.nodeCandidates' : value === 'frames' ? 'selection.frameCandidates' : 'selection.edgeCandidates'), { n: count })}
        onClick={() => choose(value)}>
        <span>{t(value === 'nodes' ? 'selection.nodes' : value === 'frames' ? 'selection.frames' : 'selection.edges')}</span>
        <span className="tabular-nums" aria-hidden="true">{count}</span>
      </button>;
    })}
  </div>;
}
