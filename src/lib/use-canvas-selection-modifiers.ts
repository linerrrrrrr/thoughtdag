import { useLayoutEffect } from 'react';
import { useStore, useStoreApi } from '@xyflow/react';
import { hasSelectionModifier } from './canvas-selection';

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
    const sync = (event: KeyboardEvent | PointerEvent) => setActive(hasSelectionModifier(event));
    const reset = () => setActive(false);
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    view.addEventListener('keydown', sync, capture);
    view.addEventListener('keyup', sync, capture);
    view.addEventListener('blur', reset, { signal: controller.signal });
    // A modifier may already be down when the pointer enters this window.
    root.addEventListener('pointerenter', sync, { signal: controller.signal });
    root.addEventListener('pointerdown', sync, capture);
    return () => { controller.abort(); reset(); };
  }, [root, flow]);
}
