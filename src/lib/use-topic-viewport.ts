import { useLayoutEffect, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { useStore } from '../store';
import { useCanvasGeometry } from './canvas-geometry-session';
import { nodeRect, nodesRect } from './frames';
import { useTopicEdit } from './mind-map';
import { useTopicBodyEdit } from './mind-map-editing';
import { foldedMindMapIds, mindMapBranchIds } from './mind-map-layout';
import { screenZoom, uiToScreen } from './ui-scale';
import { canvasToolViewport } from './use-canvas-panel-position';

/** Keep the selected topic beside its inspector. Only a map layout or fit
 * command may change zoom. Unrelated cards never enter the fitted bounds. */
export function useTopicViewport(canvasRef: RefObject<HTMLDivElement | null>,
  rfInstance: RefObject<ReactFlowInstance<ThoughtNode, ThoughtEdge> | null>, inspectedTopic: string | null,
  activeProjectId: string | null) {
  const { id: editingTopic, fitRoot } = useTopicEdit();
  useLayoutEffect(() => {
    const id = fitRoot?.id ?? editingTopic ?? inspectedTopic;
    if (!id || (!fitRoot && useTopicEdit.getState().placed === id)) return;
    const flow = rfInstance.current, canvas = canvasRef.current;
    if (!flow || !canvas) return;
    const reveal = () => {
      if (!fitRoot && useTopicBodyEdit.getState().session) return;
      const graph = useStore.getState();
      const topic = graph.nodes.find(n => n.id === id && n.data.mindMap);
      if (fitRoot) useTopicEdit.setState({ fitRoot: null });
      if (!topic && editingTopic) useTopicEdit.setState({ id: null, placed: undefined });
      if (!topic || document.body.classList.contains('tdag-connecting')
        || topic.dragging || useCanvasGeometry.getState().session) return;
      const pane = canvas.getBoundingClientRect();
      const panel = document.querySelector<HTMLElement>('[data-selection-properties], [data-research-panel]');
      const view = panel ? canvasToolViewport(canvas, panel) : { x: 0, y: 0, width: pane.width, height: pane.height };
      const left = Math.max(view.x, uiToScreen(90)), top = Math.max(view.y, uiToScreen(142));
      // Reserve space for the selected topic and its actions.
      const right = view.x + view.width - Math.min(view.width * 0.2, uiToScreen(panel ? 128 : 48));
      const bottom = view.y + view.height - uiToScreen(60);
      if (right <= left || bottom <= top) return;
      const { zoom, x, y } = flow.getViewport();
      if (fitRoot) {
        const tree = mindMapBranchIds(graph.edges, id);
        const hidden = foldedMindMapIds(graph.nodes, graph.edges);
        const box = nodesRect(graph.nodes.filter(n => tree.has(n.id) && !hidden.has(n.id)));
        if (!box || (!fitRoot.enlarge && x + box.x * zoom >= left && x + (box.x + box.width) * zoom <= right
          && y + box.y * zoom >= top && y + (box.y + box.height) * zoom <= bottom)) return;
        const scale = Math.min(fitRoot.enlarge ? screenZoom(1.25) : zoom, (right - left) / box.width, (bottom - top) / box.height);
        void flow.setViewport({ zoom: scale, x: (left + right) / 2 - (box.x + box.width / 2) * scale,
          y: (top + bottom) / 2 - (box.y + box.height / 2) * scale });
        return;
      }
      const box = nodeRect(topic);
      const px = x + box.x * zoom, py = y + box.y * zoom;
      if (!editingTopic && (!panel || (px >= left && px + box.width * zoom <= right
        && py >= top && py + box.height * zoom <= bottom))) return;
      const dx = Math.max(left - px, Math.min(0, right - px - box.width * zoom));
      const mini = canvas.querySelector('.react-flow__minimap')?.getBoundingClientRect();
      const limit = mini?.width && px + dx + box.width * zoom > mini.left - pane.left - 12
        ? Math.min(bottom, mini.top - pane.top - 40) : bottom;
      const dy = Math.max(top - py, Math.min(0, limit - py - box.height * zoom));
      if (dx || dy) void flow.setViewport({ x: x + dx, y: y + dy, zoom });
    };
    reveal();
    if (fitRoot || !inspectedTopic) return;
    let width = canvas.clientWidth, height = canvas.clientHeight;
    const resize = new ResizeObserver(() => {
      if (canvas.clientWidth === width && canvas.clientHeight === height) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      reveal();
    });
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [editingTopic, inspectedTopic, fitRoot, activeProjectId, canvasRef, rfInstance]);
}
