import { useRef, useSyncExternalStore, type ClipboardEvent } from 'react';
import { isTextEditingTarget } from './canvas-shortcuts';
import { explorerItems, type ImportItem } from './explorer-import';

// One format probe per window activation, regardless of how many folder
// nodes are visible. A newer local copy takes precedence over the OS clipboard.
type Source = 'unknown' | 'internal' | 'external';
let source: Source = 'unknown';
let revision = 0;
const listeners = new Set<() => void>();
function update(next: Source) {
  revision++;
  source = next;
  listeners.forEach(listener => listener());
}
export const copiedInExplorer = () => update('internal');
function checkFiles() {
  update('unknown');
  const request = revision;
  void window.desktop?.fileClipboard?.().then(available => {
    if (request === revision && available) update('external');
  }).catch(() => {});
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('focus', checkFiles);
    checkFiles();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('focus', checkFiles);
  };
}

const snapshot = () => source;
export function useExplorerPaste(importItems: (items: ImportItem[], dir: string) => void) {
  const current = useSyncExternalStore(subscribe, snapshot);
  const request = useRef<{ dir: string; target: HTMLElement; expires: number } | undefined>(undefined);
  function pasteInto(target: HTMLElement | null, dir: string) {
    if (!target || current !== 'external' || !window.desktop?.fileClipboard) return false;
    target.focus({ preventScroll: true });
    const pending = { dir, target, expires: performance.now() + 1000 };
    request.current = pending;
    void window.desktop.fileClipboard(true).catch(() => false).then(available => {
      if (!available && request.current === pending) { request.current = undefined; checkFiles(); }
    });
    return true;
  }
  function onPaste(event: ClipboardEvent, dir: string) {
    event.stopPropagation();
    if (isTextEditingTarget(event.target)) return;
    event.preventDefault();
    const pending = request.current;
    request.current = undefined;
    const items = explorerItems(event.clipboardData, true);
    if (items.length) importItems(items, pending?.target === event.target && pending.expires > performance.now() ? pending.dir : dir);
  }
  return { available: current === 'external', internal: current === 'internal', pasteInto, onPaste };
}
