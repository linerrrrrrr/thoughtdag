import { useLayoutEffect } from 'react';
import { useStore, useStoreApi } from '@xyflow/react';
import { hasSelectionModifier } from './canvas-selection';
import { hasAlignmentModifier } from './canvas-shortcuts';
import { useCanvasGeometry } from './canvas-geometry-session';
import { isImeComposing } from '../utils';

const presses = new WeakMap<HTMLElement, { additive: boolean; pointerId: number }>();
export const canvasGeometryPress = (root: HTMLElement) => presses.get(root);

/** Panels consume shortcuts locally. Observe the held modifiers before that
 * happens, without preventing a field's own selection or keyboard actions. */
export function useCanvasSelectionModifiers() {
  const flow = useStoreApi();
  const root = useStore(state => state.domNode);
  useLayoutEffect(() => {
    const view = root?.ownerDocument.defaultView;
    if (!root || !view) return;
    const setActive = (active: boolean) => {
      if (flow.getState().multiSelectionActive !== active) flow.setState({ multiSelectionActive: active });
    };
    let additive = false;
    const owned = () => {
      const session = useCanvasGeometry.getState().session;
      return session?.root === root ? session : null;
    };
    const update = () => {
      const press = presses.get(root);
      setActive(!owned() && (press ? press.additive : additive));
    };
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || isImeComposing(event)) return;
      additive = hasSelectionModifier(event);
      owned()?.assist(hasAlignmentModifier(event));
      update();
    };
    const sync = (event: PointerEvent) => { additive = hasSelectionModifier(event); update(); };
    const press = (event: PointerEvent) => {
      if (event.button === 0 && event.isPrimary && !owned()) {
        const target = event.target instanceof Element ? event.target : null;
        const node = target?.closest<HTMLElement>('.react-flow__node[data-id]');
        const handle = node && flow.getState().nodeLookup.get(node.dataset.id!)?.dragHandle;
        if (node && !target?.closest('.nodrag') && (!handle || target?.closest(handle))) {
          presses.set(root, { additive: hasSelectionModifier(event), pointerId: event.pointerId });
        } else presses.delete(root);
      }
      sync(event);
    };
    const release = (event: PointerEvent) => {
      const pending = presses.get(root);
      if (pending?.pointerId !== event.pointerId) return;
      // The native drag and click events following pointerup still own the press.
      setTimeout(() => { if (presses.get(root) === pending) { presses.delete(root); update(); } }, 0);
    };
    const reset = () => {
      owned()?.finish(true);
      presses.delete(root);
      additive = false;
      update();
    };
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    view.addEventListener('keydown', keys, capture);
    view.addEventListener('keyup', keys, capture);
    view.addEventListener('blur', reset, { signal: controller.signal });
    // A modifier may already be down when the pointer enters this window.
    root.addEventListener('pointerenter', sync, { signal: controller.signal });
    root.addEventListener('pointerdown', press, capture);
    view.addEventListener('pointerup', release, capture);
    view.addEventListener('pointercancel', event => {
      if (presses.get(root)?.pointerId === event.pointerId) reset();
    }, capture);
    const stop = useCanvasGeometry.subscribe((state, previous) => { if (state.session !== previous.session) update(); });
    return () => { controller.abort(); stop(); reset(); };
  }, [root, flow]);
}
