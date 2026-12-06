// Only live canvas documents subscribe. Cold cards and docked readers have
// no work on camera frames. A document subscribes again when explicitly opened.
const listeners = new Set<() => void>();

export function onNextCanvasDocumentMotion(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyCanvasDocumentMotion() {
  for (const listener of listeners) {
    listeners.delete(listener);
    listener();
  }
}
