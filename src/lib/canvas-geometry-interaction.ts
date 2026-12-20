import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtNode } from '../types';
import { createAlignmentScene, type CanvasFlowStore } from './canvas-alignment-scene';
import { beginCanvasGeometry, useCanvasGeometry } from './canvas-geometry-session';
import { browserZoom } from './ui-scale';
import { useUiStore } from './ui-store';

const shape = (node: ThoughtNode) => [node.parentId, node.data.stepKind, node.data.detailLevel, node.data.isCollapsed,
  node.data.lockAspectRatio, node.hidden, node.selectable, node.position.x, node.position.y].join('/');

export function openAlignmentGesture(options: {
  flow: CanvasFlowStore;
  originals: ThoughtNode[];
  kind: 'move' | 'resize';
  assist: (held: boolean) => void;
  refresh: (cameraMoved: boolean) => void;
  finish: (cancel: boolean) => void;
}) {
  const { flow, originals, kind } = options;
  const root = flow.getState().domNode;
  if (!root) return;
  const { activeId: canvasId, switching } = useProjects.getState();
  if (switching) return;
  const members = new Set(originals.map(node => node.id));
  const originalsById = new Map(originals.map(node => [node.id, shape(node)]));
  const owner = beginCanvasGeometry({ root, canvasId, members, kind, assist: options.assist, finish: options.finish });
  if (!owner) return;
  const scene = createAlignmentScene(flow, root, members);
  let pending = 0;
  let cameraMoved = false;
  const schedule = (moved = false) => {
    cameraMoved ||= moved;
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      const moved = cameraMoved;
      cameraMoved = false;
      if (owner.owns()) options.refresh(moved);
    });
  };
  const cancel = () => { if (owner.owns()) options.finish(true); };
  const unsubscribe = [
    flow.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2] || !state.nodesDraggable && previous.nodesDraggable || state.domNode !== root) cancel();
      else if (state.transform !== previous.transform) schedule(true);
      else if (state.width !== previous.width || state.height !== previous.height) schedule();
    }),
    browserZoom.subscribe(cancel),
    useUiStore.subscribe((state, previous) => { if (state.canvasDetail !== previous.canvasDetail) cancel(); }),
    useStore.subscribe((state, previous) => {
      if (state.nodes === previous.nodes) return;
      const current = state.nodes.filter(node => members.has(node.id));
      if (current.length !== members.size || current.some(node => shape(node) !== originalsById.get(node.id))) cancel();
      else if (useCanvasGeometry.getState().guides.length) schedule();
    }),
  ];
  return {
    root,
    scene,
    owns: owner.owns,
    observeScene: () => scene.observe(() => schedule()),
    publish: owner.publish,
    close() {
      cancelAnimationFrame(pending);
      unsubscribe.forEach(stop => stop());
      scene.dispose();
      owner.end();
    },
  };
}
