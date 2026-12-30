import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { materialSource, readEditedText, type DraftReads } from './edited-text';
import { compact, recordKey } from './model';
import { readTextSelection, rememberSelection, selectionCheckpoint } from './records';

const movement = /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/;
const modifier = /^(Shift|Control|Meta|Alt)$/;
const editingEvents = ['beforeinput', 'input', 'compositionstart', 'copy', 'cut', 'paste', 'drop', 'dragstart'];

/** A live selection may turn into a replacement, cut or copy long after the
 * pointer was released. Only the selection that created this entry can undo it. */
export function watchSelection(commit: () => (() => void) | undefined, current: () => boolean, editing = false, doc = document) {
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  let undo: (() => void) | undefined;
  let timer: number | undefined;
  const finish = () => {
    clearTimeout(timer);
    controller.abort();
    undo = undefined;
  };
  const reject = () => {
    const rollback = undo;
    finish();
    if (current()) rollback?.();
  };
  const check = () => { if (!current()) finish(); };
  const record = () => {
    if (current() && !doc.hidden) undo = commit();
    if (!undo) finish();
  };
  doc.addEventListener('pointerdown', e => { if (e.button === 0) finish(); }, options);
  doc.addEventListener('selectionchange', check, options);
  doc.addEventListener('visibilitychange', finish, options);
  for (const type of editingEvents) doc.addEventListener(type, reject, options);
  doc.addEventListener('keydown', e => {
    if (modifier.test(e.key)) return;
    if (!current()) return finish();
    if (movement.test(e.key)) {
      if (e.shiftKey) reject();
      else finish();
    } else if (e.key === 'Escape' || e.key === 'Tab' || ((e.ctrlKey || e.metaKey) && (e.code === 'KeyS' || e.key === 'Enter'))) {
      finish();
    } else if (editing || ((e.metaKey || e.ctrlKey) && ['KeyC', 'KeyX', 'KeyV'].includes(e.code))) reject();
  }, options);
  if (editing) timer = window.setTimeout(record, 450);
  else record();
  return finish;
}

/** Observe native gestures without changing focus, browser selection or the
 * editor's keyboard handling. Selection changes alone are never evidence. */
export function observeNativeSelection(root: HTMLElement, nodeId: string, fileId: string | undefined, selector: string, draft?: DraftReads) {
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  const owner = useProjects.getState().activeId;
  const doc = root.ownerDocument;
  const host = doc.defaultView?.frameElement ?? root;
  const surface = host.closest('.react-flow__node') ? 'node' : 'detail';
  let press: { body: HTMLElement; id: number; x: number; y: number; at: number } | undefined;
  let key: { body: HTMLElement; at: number } | undefined;
  let release: (() => void) | undefined;
  let composing = false;
  const cancel = () => { press = key = undefined; };
  const scope = (target: EventTarget | null) => {
    if (composing || !doc.defaultView || !(target instanceof doc.defaultView.Element) || target.closest('button,select,input,a,video,[inert],[contenteditable="true"]')) return;
    if (!draft && target.closest('textarea')) return;
    // Canvas Markdown routes pointer events through the scroll wrapper.
    const body = target.closest<HTMLElement>(selector) ??
      (target.matches('.material-preview') ? target.querySelector<HTMLElement>(selector) : null);
    if (body && root.contains(body) && (body instanceof HTMLTextAreaElement) === !!draft) return body;
  };
  const complete = (body: HTMLElement, at: number) => {
    if (doc.hidden || !host.isConnected || !body.isConnected || owner !== useProjects.getState().activeId) return;
    // Imported HTML cannot choose the owning node or attachment.
    const attachment = doc === document
      ? body.dataset.readingAttachment ?? body.dataset.fileTextPreview ?? body.dataset.documentRichBody ?? fileId : fileId;
    const source = materialSource(nodeId, attachment);
    if (!source || useStore.getState().readingRecords[recordKey(source)]?.paused) return;
    const ms = Math.min(30000, performance.now() - at);
    release?.();
    if (draft && body instanceof HTMLTextAreaElement) {
      const { selectionStart: start, selectionEnd: end } = body;
      if (start === end) return;
      const text = body.value.slice(start, end).trim();
      if (!text) return;
      const before = body.value.slice(Math.max(0, start - 120), start);
      const after = body.value.slice(end, end + 120);
      release = watchSelection(
        () => readEditedText(source, { text, before, after, ms, surface }, draft),
        () => body.isConnected && document.activeElement === body && owner === useProjects.getState().activeId &&
          !useProjects.getState().switching && body.selectionStart === start && body.selectionEnd === end && body.value.slice(start, end).trim() === text,
        true,
      );
      return;
    }
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return;
    const text = range.toString().trim();
    if (!text || (body.closest('[data-office-preview]') && !source.text.includes(compact(text)))) return;
    const checkpoint = selectionCheckpoint(source);
    release = watchSelection(() => {
      readTextSelection(source, range, text, surface, 'drag', ms, body);
      rememberSelection(range, source);
      return checkpoint();
    }, () => !selection.isCollapsed && selection.getRangeAt(0) === range, false, doc);
  };
  root.addEventListener('pointerdown', e => {
    cancel();
    if (!e.isTrusted || e.button !== 0 || !e.isPrimary || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const body = scope(e.target);
    if (body) press = { body, id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
  }, options);
  root.addEventListener('pointerup', e => {
    const start = press;
    press = undefined;
    if (!start || start.id !== e.pointerId || !e.isTrusted || start.body !== scope(e.target)) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 3) complete(start.body, start.at);
  }, options);
  root.addEventListener('keydown', e => {
    if (!e.isTrusted || e.isComposing || e.keyCode === 229 || !e.shiftKey || e.altKey || !movement.test(e.key)) {
      if (!modifier.test(e.key)) cancel();
      return;
    }
    const body = scope(e.target);
    if (body) key ??= { body, at: performance.now() };
  }, options);
  root.addEventListener('keyup', e => {
    if (!key || !e.isTrusted || !movement.test(e.key)) return;
    if (key.body === scope(e.target)) complete(key.body, key.at);
    key = undefined;
  }, options);
  root.addEventListener('compositionstart', () => { composing = true; }, options);
  root.addEventListener('compositionend', () => { composing = false; }, options);
  for (const type of [...editingEvents, 'pointercancel', 'focusout']) root.addEventListener(type, cancel, options);
  return () => {
    controller.abort();
    release?.();
  };
}
