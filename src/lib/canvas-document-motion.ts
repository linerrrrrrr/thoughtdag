// Only live canvas documents subscribe. Cold cards and docked readers do not
// participate in canvas node-drag notifications.
const listeners = new Set<() => void>();

export function onCanvasDocumentMotion(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyCanvasDocumentMotion() {
  for (const listener of [...listeners]) listener();
}
