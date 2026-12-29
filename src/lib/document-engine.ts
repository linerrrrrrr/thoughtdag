// Retry reading projections after a mode change without replacing the document host.
let generation = 0;
const listeners = new Set<() => void>();
export const documentModeVersion = () => generation;
export const subscribeDocumentMode = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function documentModeChanged() {
  generation++;
  listeners.forEach(listener => listener());
}
