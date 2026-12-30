import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { MessageCirclePlus, TextCursor } from 'lucide-react';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { applyObjectSelection, leaveRegionForObjectPick } from '../../lib/canvas-editing';
import { focusedHtmlPage } from '../../lib/html-highlights';
import { uiScale } from '../../lib/ui-scale';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { canvasRect, passageAreas, passageControls, readSideSelection } from './side-chat-dom';
import { askSide } from './side-chat-view';

function selectedPassage(canvas: HTMLElement, target?: Element) {
  const frame = target instanceof HTMLIFrameElement ? target : !target && focusedHtmlPage(canvas)?.defaultView?.frameElement;
  const doc = frame instanceof HTMLIFrameElement ? frame.contentDocument : document;
  const selection = doc?.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const element = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement;
  const area = (frame || element)?.closest<HTMLElement>(passageAreas);
  const host = area?.closest<HTMLElement>('.react-flow__node');
  const owner = host?.querySelector(':scope > [data-side-chat-available]') && host.dataset.id;
  if (!area || !owner || !canvas.contains(area) || element?.closest(passageControls) || area.hasAttribute('data-highlighter-active')) return;
  if (area.matches('.pdf-document-pages') && !range.startContainer.parentElement?.closest('.tdag-textlayer')) return;
  const source = area.dataset.sideAnswer;
  const parent = area.closest<HTMLElement>('[data-branch]')?.dataset.branch;
  if (source && !parent) return;
  const data = useStore.getState().nodes.find(node => node.id === (source ?? owner))?.data;
  if (!data || data.archived || data.isLoading || data.isEditingResponse) return;
  if (area.matches('[data-reading-text]') && !data.question) return;
  if (range.toString().trim()) return { area, range, owner, data, nested: source && parent ? { source, parent } : undefined };
}

type Passage = NonNullable<ReturnType<typeof selectedPassage>>;

// Resolve the occurrence only when asking, never during ordinary selection or copying.
function askPassage({ area, range, owner, data, nested }: Passage) {
  if (!area.isConnected || !area.closest('.react-flow__node')?.querySelector(':scope > [data-side-chat-available]')) return;
  const chosen = readSideSelection(area, range, data);
  if (!chosen) return;
  askSide(owner, chosen, nested);
  if (area instanceof HTMLIFrameElement) area.contentDocument?.getSelection()?.removeAllRanges();
}

function placeAction(action: HTMLButtonElement, { area, range }: Passage) {
  const bounds = (area.closest('.branch-log, [data-content-body]') ?? area).getBoundingClientRect();
  const lines = [...range.getClientRects()].map(rect => canvasRect(area, rect)).filter(r => r.width && r.height && r.bottom > Math.max(0, bounds.top)
    && r.top < Math.min(innerHeight, bounds.bottom) && r.left < innerWidth && r.right > 0);
  const last = lines.at(-1);
  if (!last) return false;
  const scale = uiScale();
  const { width, height } = action.getBoundingClientRect();
  const gap = 6 * scale;
  const left = Math.min(innerWidth - width - gap, last.right - width / 2);
  const top = last.bottom + gap + height <= innerHeight ? last.bottom + gap : lines[0].top - gap - height;
  action.style.left = Math.max(gap, left) / scale + 'px';
  action.style.top = Math.max(gap, top) / scale + 'px';
  return true;
}

// One selection listener per editable canvas, independent of the number of cards.
export function SideChatPick({ showButton, showSelection, canvasRef }: {
  showButton: boolean; showSelection: boolean; canvasRef: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState(false);
  const [near, setNear] = useState<Passage | null>(null);
  if (active && !showButton) setActive(false);
  if (near && !showSelection) setNear(null);
  const cancel = () => { setActive(false); setNear(null); };
  useDismissableLayer({
    open: active || !!near, refs: [button, tip, action], onDismiss: cancel, restoreFocus: false,
    priority: 5,
    ignoreOutside: e => active && e.target instanceof Element && !!e.target.closest(passageAreas),
  });

  const toggle = () => {
    const canvas = canvasRef.current;
    if (!canvas || active) return cancel();
    const current = selectedPassage(canvas);
    canvas.querySelectorAll<HTMLButtonElement>('[data-highlighter-toggle][aria-pressed="true"]').forEach(pen => pen.click());
    canvas.querySelectorAll<HTMLButtonElement>('[data-pdf-mode="read"][aria-pressed="false"]').forEach(read => read.click());
    leaveRegionForObjectPick(false);
    applyObjectSelection([], []);
    setNear(null);
    setActive(!current);
    if (current) askPassage(current);
    else window.getSelection()?.removeAllRanges();
  };

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (!active && !showSelection)) return;
    if (active) canvas.classList.add('side-chat-picking');
    const finish = (event: MouseEvent | KeyboardEvent) => {
      if ('button' in event ? event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
        : !event.shiftKey || event.isComposing) return;
      if (!(event.target instanceof Element) || event.target.closest(passageControls + ', a') || !event.target.closest(passageAreas)) return;
      const current = selectedPassage(canvas, event.target);
      if (!current || !current.area.contains(event.target)) return;
      if ('button' in event && (active || !(current.area instanceof HTMLIFrameElement))) {
        // A drag can end with a link click. HTML previews already block navigation
        // and relay the click so ordinary selections still focus their card.
        const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
        canvas.addEventListener('click', stop, { once: true, capture: true });
        requestAnimationFrame(() => canvas.removeEventListener('click', stop, true));
      }
      if (!active) return setNear(current);
      setActive(false);
      askPassage(current);
    };
    const switchTool = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-highlighter-toggle], [data-pdf-mode]')) setActive(false);
    };
    canvas.addEventListener('mouseup', finish, true);
    canvas.addEventListener('keyup', finish, true);
    if (active) canvas.addEventListener('click', switchTool, true);
    return () => {
      canvas.classList.remove('side-chat-picking');
      canvas.removeEventListener('mouseup', finish, true);
      canvas.removeEventListener('keyup', finish, true);
      canvas.removeEventListener('click', switchTool, true);
    };
  }, [canvasRef, active, showSelection]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !near || !action.current) return;
    const clear = () => setNear(null);
    if (!placeAction(action.current, near)) return clear();
    const doc = near.range.startContainer.ownerDocument ?? document;
    const changed = () => {
      const selection = doc.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || selection.getRangeAt(0) !== near.range) clear();
    };
    const viewport = canvas.querySelector('.react-flow__viewport');
    const observer = new MutationObserver(clear);
    if (viewport) observer.observe(viewport, { attributeFilter: ['style'] });
    const card = near.area.closest('.react-flow__node')?.querySelector(':scope > [data-side-chat-available]');
    if (card) observer.observe(card, { attributeFilter: ['data-side-chat-available'] });
    canvas.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    doc.addEventListener('selectionchange', changed);
    return () => {
      observer.disconnect();
      canvas.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
      doc.removeEventListener('selectionchange', changed);
    };
  }, [near, canvasRef]);

  const label = t(active ? 'sideChat.pickCancel' : 'sideChat.ask');
  return <>
    {showButton && <button type="button" data-canvas-ask ref={button} aria-label={label} data-tooltip={label}
      data-tooltip-icon-only aria-pressed={active} className="canvas-toolbar-button"
      onMouseDown={e => e.preventDefault()} onClick={toggle}>
      <TextCursor size={17} strokeWidth={1.75} aria-hidden />
    </button>}
    {active && createPortal(<div data-side-pick="" data-type-surface="portal" className="side-chat-tip" role="status" ref={tip}>
      <TextCursor size={16} aria-hidden />{t('sideChat.pickHint')}
      <button type="button" onClick={cancel}>{t('common.cancel')} <kbd>Esc</kbd></button>
    </div>, document.body)}
    {near && createPortal(<button type="button" data-side-ask="" ref={action} className="side-chat-ask" data-selection-menu=""
      data-type-surface="portal" aria-label={t('sideChat.ask')} onMouseDown={event => event.preventDefault()}
      onClick={event => {
        event.stopPropagation();
        setNear(null);
        askPassage(near);
      }}><MessageCirclePlus size={15} aria-hidden />{t('sideChat.askShort')}</button>, document.body)}
  </>;
}
