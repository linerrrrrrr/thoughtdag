import type { SuperDoc } from 'superdoc';
import type { SelectionInfo } from 'superdoc/ui';
import { t } from '../i18n';
import { recordDocxHighlightStroke } from './docx-session';
import { readNativeDocxSelectionHasInk } from './docx-highlight-reader';
import { cancelDocxAnnotations, enqueueDocxAnnotation } from './docx-annotation-queue';
import { isDocxInputTarget } from './docx-input-boundary';
import { toast } from './ui-store';

/** The CJK renderer exposes the portable range on its UI selection, while
 * the newer renderer also returns it from the document API. */
async function selectedText(instance: SuperDoc): Promise<SelectionInfo | undefined> {
  const doc = instance.activeEditor?.doc;
  if (!doc) return;
  const info = await doc.selection.current({ includeText: true });
  if (info.selectionTarget) return info;
  const selection = instance.ui.selection.getSnapshot();
  return { ...selection, text: selection.quotedText, activeMarks: [...selection.activeMarks],
    activeCommentIds: [...selection.activeCommentIds], activeChangeIds: [...selection.activeChangeIds] };
}

async function hasInk(instance: SuperDoc, info: SelectionInfo) {
  const local = readNativeDocxSelectionHasInk(instance, info);
  if (local !== undefined) return local;
  const format = instance.activeEditor?.doc?.format;
  // readSelection is a V2 capability. The legacy renderer can still apply
  // explicit highlight/shading clears to complex native content.
  if (typeof format?.readSelection !== 'function') return true;
  const { properties: { highlight, shading } } = await format.readSelection({
    target: info.selectionTarget!, keys: ['highlight', 'shading'],
  });
  const inkOff = !highlight || highlight.state === 'unset'
    || (highlight.state === 'uniform' && (!highlight.value || highlight.value === 'none'))
    || (highlight.state === 'unresolvable' && highlight.reason === 'explicit-highlight-none');
  const shadingOff = !shading || shading.state === 'unset'
    || (shading.state === 'uniform' && (!shading.value || shading.value.val === 'nil'));
  return !(inkOff && shadingOff);
}

/** Let the native editor finish selecting before formatting the exact model range. */
export function attachDocxHighlighter(instance: SuperDoc, color: string | null, endOnInput: () => void) {
  const root = instance.element;
  if (!(root instanceof HTMLElement)) return;
  const owner = root.ownerDocument;
  let start: { id: number; x: number; y: number } | null = null;
  let gesture = 0;
  let attached = true;
  const cancel = () => {
    start = null;
    gesture++;
  };
  const onPaper = (target: EventTarget | null) => {
    const page = target instanceof Element && target.closest('.superdoc-page');
    return !!page && root.contains(page);
  };
  const begin = (event: PointerEvent) => {
    cancel();
    if (event.isPrimary && event.button === 0 && onPaper(event.target)) {
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  };
  const apply = async (stroke: number, selection: Promise<SelectionInfo | undefined>, current: () => boolean) => {
    const doc = instance.activeEditor?.doc;
    if (!doc || !current()) return;
    try {
      const info = await selection;
      const target = info?.selectionTarget;
      if (!current() || !info || !target || info.empty || !info.text?.trim()
        || info.tableSelection?.selectionMode === 'cells' || (target.story && target.story.storyType !== 'body')) return;
      if (color === null && !await hasInk(instance, info)) return;
      if (!current()) return;
      // The CJK engine paints its native highlight mark, while the worker
      // engine paints Word shading directly. The native mark exporter maps
      // custom colors to shading and standard colors to Word highlight names.
      const editor = instance.activeEditor as { state?: { schema?: { marks?: { highlight?: unknown } } } };
      const nativeMark = !!editor.state?.schema?.marks?.highlight;
      // Clear the other carrier in the same transaction so imported ink
      // cannot mask a new color or reappear after erasing, undoing or saving.
      const inline = color === null
        ? { highlight: 'none', shading: { val: 'nil', fill: 'auto' } }
        : nativeMark ? { highlight: color, shading: null }
          : { highlight: null, shading: { val: 'clear', color: 'auto', fill: color.slice(1) } };
      const beforeVersion = instance.ui.document.getVersion();
      const result = await doc.format.apply({ target, inline });
      if (!result.success) {
        if (result.failure.code !== 'NO_OP') toast('error', t('nativeDocument.commandFailed'));
        return;
      }
      if (current()) recordDocxHighlightStroke(instance, info, color !== null, beforeVersion);
      // Reveal the applied ink without moving focus or replacing a newer gesture.
      if (attached && current() && stroke === gesture) instance.ui.selection.apply({ ...target, start: target.end });
    } catch {
      if (current()) toast('error', t('nativeDocument.commandFailed'));
    }
  };
  const finish = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    const dragged = event.clientX !== start.x || event.clientY !== start.y;
    start = null;
    if (!dragged || !onPaper(owner.elementFromPoint(event.clientX, event.clientY))) return;
    const stroke = gesture;
    // Capture after the editor's pointerup handler, before a later pointerdown
    // changes the range. Serialize completed strokes instead of cancelling the
    // previous one when the next selection begins.
    const selection = selectedText(instance);
    // A queued operation may not consume a rejected capture until later.
    void selection.catch(() => {});
    void enqueueDocxAnnotation(instance, current => apply(stroke, selection, current));
  };
  const input = (event: InputEvent) => {
    if (!isDocxInputTarget(instance, event.target)) return;
    cancelDocxAnnotations(instance);
    cancel();
    endOnInput();
  };
  const key = (event: KeyboardEvent) => { if (isDocxInputTarget(instance, event.target)) gesture++; };

  root.setAttribute('data-docx-annotation-tool', color === null ? 'erase' : 'highlight');
  owner.addEventListener('pointerdown', cancel, true);
  root.addEventListener('pointerdown', begin, true);
  owner.addEventListener('beforeinput', input, true);
  owner.addEventListener('keydown', key, true);
  owner.addEventListener('pointercancel', cancel);
  owner.addEventListener('pointerup', finish);
  return () => {
    attached = false;
    cancel();
    root.removeAttribute('data-docx-annotation-tool');
    owner.removeEventListener('pointerdown', cancel, true);
    root.removeEventListener('pointerdown', begin, true);
    owner.removeEventListener('beforeinput', input, true);
    owner.removeEventListener('keydown', key, true);
    owner.removeEventListener('pointercancel', cancel);
    owner.removeEventListener('pointerup', finish);
  };
}
