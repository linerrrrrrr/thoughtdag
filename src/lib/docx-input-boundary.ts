import type { SuperDoc } from 'superdoc';

type NativeEditor = {
  view?: { dom?: HTMLElement };
  presentationEditor?: { getActiveEditor(): NativeEditor | null };
};

/** The CJK editor keeps its editable DOM in a body portal. Use the owning
 * instance's public views, so one document never consumes another's input. */
export function isDocxInputTarget(instance: SuperDoc, target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  const root = instance.element;
  if (root instanceof HTMLElement && root.contains(target)) return true;
  const editor = instance.activeEditor as NativeEditor | null;
  if (editor?.view?.dom?.contains(target)) return true;
  return editor?.presentationEditor?.getActiveEditor()?.view?.dom?.contains(target) ?? false;
}
