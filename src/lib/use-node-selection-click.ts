import { useRef, type MouseEvent, type PointerEvent } from 'react';
import type { ThoughtNode } from '../types';
import { applyObjectSelection, leaveRegionForObjectPick } from './canvas-editing';
import { canvasObjectTarget, hasSelectionModifier, type CanvasSelection } from './canvas-selection';
import { isFrameNode } from './frames';

function outsideSelection(target: Element, selection: CanvasSelection, single?: ThoughtNode) {
  const object = canvasObjectTarget(target);
  if (!object) return false;
  const { id, edgeLabelFor, queueOwner } = object.dataset;
  if (edgeLabelFor || object.matches('.react-flow__edge')) {
    return !selection.edges.some(edge => edge.id === (edgeLabelFor ?? id));
  }
  const owner = queueOwner ?? id;
  return owner !== single?.id && !selection.nodes.some(node => node.id === owner)
    && !selection.frames.some(frame => frame.id === owner);
}

/** Consume a physical click before nested controls or React Flow can act on it.
 * Pointer cancellation does not cancel the browser's click or double-click. */
export function useNodeSelectionClick(selection: CanvasSelection, single?: ThoughtNode) {
  const press = useRef<'object' | 'pane' | null>(null);
  const firstClickDismissed = useRef(false);
  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 || !event.isPrimary) return;
      press.current = null;
      const target = event.target;
      if ((!selection.nodes.length && (!single || isFrameNode(single))) || hasSelectionModifier(event)
        || !(target instanceof Element) || !event.currentTarget.contains(target)) return;
      if (target.matches('.react-flow__pane')) {
        // The pane owns click vs. marquee vs. pan. Only exclude this click
        // from the double-click that creates a new question.
        press.current = 'pane';
        return;
      }
      if (!outsideSelection(target, selection, single)) return;

      // Consecutive notebook cells share a session. Let the button's click
      // run the next cell without consuming a separate click to deselect.
      const previous = selection.nodes[0] ?? single;
      if (previous?.data.stepKind === 'notebook-cell' && selection.nodes.length <= 1
        && (!single || single.id === previous.id) && !selection.frames.length && !selection.edges.length
        && target.closest('[data-runnable-node="notebook-cell"] button[data-runnable-run]:enabled')) return;

      press.current = 'object';
      leaveRegionForObjectPick(false);
      applyObjectSelection([], []);

      // Resize controls defer picking until the drag threshold is crossed.
      if (target.closest('[data-node-resize]')) {
        event.preventDefault();
        return;
      }
      event.stopPropagation();
      // React Flow starts header and wire drags from mousedown or touchstart.
      if (target.closest('.react-flow__handle') || (target.closest('.drag-handle') && !target.closest('.nodrag'))) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onMouseDownCapture(event: MouseEvent) {
      if (press.current === 'object' && event.button === 0) event.preventDefault();
    },
    onClickCapture(event: MouseEvent) {
      if (!event.detail) return; // Keyboard activation has no pointer press.
      if (event.detail === 1) firstClickDismissed.current = !!press.current;
      if (press.current !== 'object') return;
      event.preventDefault();
      event.stopPropagation();
    },
    onDoubleClickCapture(event: MouseEvent) {
      if (!firstClickDismissed.current && !press.current) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
