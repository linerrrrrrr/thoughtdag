import { useLayoutEffect, useRef, useState } from 'react';
import { useCanvasEditing } from './canvas-editing';
import { type CardOwner, useCanvasToolCards } from './canvas-tool-card-store';
export { useCanvasToolCards } from './canvas-tool-card-store';

type CardOptions = Partial<Pick<CardOwner, 'placement'>> & { activationKey?: string };
const propertiesCardName = 'selection-properties';

/** Relinquishing the slot closes the old card without cancelling its draft. */
export function useCanvasToolCard(name: string, requested: boolean, onSuspend: () => void,
  { placement = 'right', activationKey = '' }: CardOptions = {}): boolean {
  const [token] = useState(() => Symbol(name));
  const suspend = useRef(onSuspend);
  const active = useCanvasToolCards((state) => state.active);
  useLayoutEffect(() => { suspend.current = onSuspend; });
  useLayoutEffect(() => {
    if (!requested) return;
    const previous = useCanvasToolCards.getState().active;
    // The inspector owns marquee editing. Opening any other card ends that
    // session, even when its command still uses the selected graph objects.
    if (name !== propertiesCardName) useCanvasEditing.getState().suspendSelectionRegion();
    useCanvasToolCards.setState({ active: { token, name, placement, suspend: () => suspend.current() } });
    if (previous?.token !== token) previous?.suspend();
    return () => {
      if (useCanvasToolCards.getState().active?.token === token) {
        useCanvasToolCards.setState({ active: null });
      }
    };
  }, [name, requested, token, activationKey, placement]);
  return requested && active?.token === token;
}

/** Replacing an inspector preserves its selection, but only a new selection reopens it. */
export function useCanvasSelectionCard(selectionKey: string, enabled: boolean, reopen = 0) {
  const active = useCanvasToolCards(state => state.active);
  const [request, setRequest] = useState(() => ({ selectionKey, reopen, open: !!selectionKey && enabled }));
  if (request.selectionKey !== selectionKey || request.reopen !== reopen) {
    // Locate actions inside search, chat, and other tools update the selection
    // without replacing the tool the user is still using. Explicit canvas
    // selection, including a completed marquee, reopens the inspector.
    const canReplace = request.reopen !== reopen || !active || active.name === propertiesCardName;
    setRequest({ selectionKey, reopen, open: !!selectionKey && enabled && canReplace });
  }
  const open = useCanvasToolCard(propertiesCardName, request.open && enabled, () => setRequest(previous => ({ ...previous, open: false })),
    { activationKey: JSON.stringify([request.selectionKey, request.reopen]) });
  const close = () => {
    const card = useCanvasToolCards.getState().active;
    if (card?.name !== propertiesCardName) return;
    useCanvasEditing.getState().suspendSelectionRegion();
    card.suspend();
  };
  return { open, close };
}
