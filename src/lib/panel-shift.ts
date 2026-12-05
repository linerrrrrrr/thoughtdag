import { useCanvasToolCards } from './use-canvas-tool-card';
import { useStore } from '../store';
import { uiToScreen, uiViewport } from './ui-scale';

/** Screen pixels occupied inside the canvas column by a floating edge inspector. */
export function panelShift(nodeId: string): number {
  const nodes = useStore.getState().nodes;
  if (!nodes.some((node) => node.id === nodeId)) return 0;
  if (useCanvasToolCards.getState().active?.name === 'selection-properties' && useStore.getState().edges.some(edge => edge.selected)) {
    const inspector = document.querySelector<HTMLElement>('[data-selection-properties]');
    const canvas = document.querySelector('.react-flow');
    return inspector && canvas && uiViewport().width >= 768
      ? Math.max(0, canvas.getBoundingClientRect().right - inspector.getBoundingClientRect().left + uiToScreen(16)) : 0;
  }
  return 0;
}
