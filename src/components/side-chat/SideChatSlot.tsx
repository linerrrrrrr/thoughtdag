import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow } from '@xyflow/react';
import { ChevronDown, ChevronUp, ChevronsRight, Ellipsis, Loader2, LocateFixed, MessagesSquare, Plus, SquarePen, Trash2, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { SideBranchIcon, SideCardIcon, sideChatIconProps } from '../../lib/ui-icons';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useUiStore } from '../../lib/ui-store';
import { detachSide, sideDraftKey, sideThreads, type SideThread } from '../../lib/side-chat';
import { SideDiscussionEditor } from './SideDiscussionEditor';
import { motionDuration } from '../../lib/motion';
import { useStore } from '../../store';
import { isViewerMode } from '../../lib/viewer-mode';
import { makeCard, openCardRail } from './card-actions';
import { askSide, closeSide, deleteSideChat, minimizeSide, showSide, sideFold, useSideView, type SideView } from './side-chat-view';
import { canvasRect, protect, passageRange, showPassage, sideSource, useSidePassages } from './side-chat-dom';
import { SideChatFrame } from './SideChatFrame';
import { passageLimits, useRevealSide, useSideViewport } from './use-side-viewport';
import SideChatBody from './SideChatBody';
import { SideChatStop } from './SideChatQueue';
import './SideChat.css';

const CardWorkspace = lazy(() => import('./CardWorkspace'));

type Mounted = { host: HTMLElement; view: SideView; threads: SideThread[] };

function SideSwitch({ thread, index, active, expanded, close }: {
  thread: SideThread; index: number; active: boolean; expanded: boolean; close: () => void;
}) {
  const t = useT();
  const key = sideDraftKey(thread.turns.at(-1)!.node);
  const draft = useUiStore(s => s.drafts[key]?.trim());
  const first = thread.turns[0].node.data;
  const text = (first.displayName?.trim() || first.question || thread.mark?.text || draft || t('sideChat.new')).replace(/\s+/g, ' ');
  const label = [t('sideChat.title') + ' ' + (index + 1), text.length > 52 ? text.slice(0, 51) + '…' : text, draft && t('sideChat.draft')].filter(Boolean).join(' · ');
  const busy = thread.turns.some(({ node }) => node.data.isLoading || node.data.archived);
  return <div className="side-chat-row" data-rail-row="" data-type-surface="node-badge" data-expanded={expanded || undefined}
    onPointerLeave={expanded ? close : undefined}
    onBlur={e => { if (expanded && !e.currentTarget.contains(e.relatedTarget)) close(); }}>
    <button type="button" data-rail-chat={thread.id} data-open-side={thread.id} data-depth={thread.depth || undefined}
      aria-pressed={active} aria-label={label} data-tooltip-reveal="" onClick={() => { close(); showSide(thread.surface, thread.id); }}>
      <MessagesSquare size={15} />
      <span aria-hidden="true">{label}</span>
    </button>
    {expanded && !isViewerMode && <button type="button" className="object-action-danger" data-icon-only="" data-rail-delete={thread.id}
      aria-label={t('sideChat.delete') + ' · ' + label} disabled={busy} data-tooltip={t(busy ? 'sideChat.unavailable' : 'sideChat.delete')}
      onClick={() => { close(); void deleteSideChat(thread.surface, thread.id, label); }}>
      <Trash2 size={15} strokeWidth={1.75} aria-hidden />
    </button>}
  </div>;
}

// The scroll box is in canvas units. Its children follow the live control scale.
function railMetrics(el: HTMLElement) {
  const row = Math.max(1, el.scrollHeight / Math.max(1, el.childElementCount));
  const slots = Math.floor((el.clientHeight + 1) / row);
  const max = el.scrollHeight - el.clientHeight;
  return { row, slots, max, stacked: max > 1 && slots >= 3 };
}

function revealSwitch(button: HTMLElement) {
  button = button.closest<HTMLElement>('.side-chat-row') ?? button;
  const el = button.parentElement;
  if (!el || el.scrollHeight <= el.clientHeight + 1) return;
  const { row, stacked } = railMetrics(el);
  const top = Array.from(el.children).indexOf(button) * row;
  const inset = stacked ? row : 0;
  if (top < el.scrollTop + inset - 1) el.scrollTop = top - inset;
  else if (top + row > el.scrollTop + el.clientHeight - inset + 1) el.scrollTop = top + row + inset - el.clientHeight;
}

function SideRail({ host, view, threads, reading }: Mounted & { reading: boolean }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  useSideViewport(host, root, view.owner, 'rail');
  const list = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  useDismissableLayer({ open: !!preview, refs: [list], onDismiss: closePreview, restoreFocus: false, dismissOnFocusOutside: true });
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // Use the shared reveal delay. The row stays open when moving from its title to Delete.
    const observer = new MutationObserver(() => {
      const trigger = el.querySelector<HTMLElement>('[data-rail-chat][data-tooltip-revealed]');
      if (!trigger || el.hasAttribute('data-rail-rest')) return;
      el.style.setProperty('--rail-room', trigger.style.getPropertyValue('--tooltip-room'));
      setPreview(trigger.dataset.railChat!);
    });
    observer.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-tooltip-revealed', 'data-rail-rest'] });
    return () => observer.disconnect();
  }, []);
  const [hidden, setHidden] = useState({ above: 0, below: 0 });
  const [resting, setResting] = useState<{ edge: keyof typeof hidden; x: number; y: number; at: number } | null>(null);
  const repeatTimer = useRef(0);
  const repeated = useRef(false);
  const stopPaging = useCallback(() => {
    window.clearTimeout(repeatTimer.current);
    repeatTimer.current = 0;
  }, []);
  useLayoutEffect(() => {
    window.addEventListener('blur', stopPaging);
    return () => { stopPaging(); window.removeEventListener('blur', stopPaging); };
  }, [stopPaging, view.owner]);
  const readingOpen = !!view.reading && view.mode === 'dock';
  const activeId = view.current ?? view.card;
  const source = useStore(state => state.nodes.find(node => node.id === view.owner)?.data);
  const cards = source?.sideCards;
  useDismissableLayer({ open: view.mode === 'rail', refs: [root], priority: -.75,
    onDismiss: closeSide, restoreFocus: false, dismissOnOutside: false });
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const update = () => {
      const { row, max, stacked } = railMetrics(el);
      // Each visible stack covers one more entry. At the boundary that row is a real switch.
      const count = (distance: number) => stacked && distance > 1 ? Math.ceil((distance - 1) / row) + 1 : 0;
      const above = count(el.scrollTop), below = count(max - el.scrollTop);
      setHidden(prev => prev.above === above && prev.below === below ? prev : { above, below });
    };
    const layout = () => {
      el.classList.toggle('nowheel', el.scrollHeight > el.clientHeight + 1);
      const active = el.querySelector<HTMLElement>(':focus-visible') ?? el.querySelector<HTMLElement>('[aria-pressed=true]');
      if (active) revealSwitch(active);
      update();
    };
    const ro = new ResizeObserver(layout);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    layout();
    return () => { ro.disconnect(); el.removeEventListener('scroll', update); };
  }, [activeId, reading, readingOpen, threads.length, cards?.length]);

  const current = readingOpen ? 0 : (reading ? 1 : 0) + (view.card
    ? (cards?.findIndex(card => card.id === view.card) ?? -1)
    : (cards?.length ?? 0) + threads.findIndex(thread => thread.id === view.current));
  const total = (reading ? 1 : 0) + (cards?.length ?? 0) + threads.length;
  const stack = (edge: keyof typeof hidden) => {
    const count = hidden[edge];
    if (!count) return null;
    const held = resting?.edge === edge;
    const above = edge === 'above';
    const includesCurrent = (readingOpen || !!activeId) && (above ? current < count : current >= total - count);
    const Icon = above ? ChevronUp : ChevronDown;
    const name = fmt(t(above ? 'sideChat.moreAbove' : 'sideChat.moreBelow'), { count });
    const page = (pointer?: { x: number; y: number }) => {
      const el = list.current;
      if (!el) return false;
      const { row, slots, max } = railMetrics(el);
      const step = (slots - 2) * row;
      const target = Math.max(0, Math.min(max, el.scrollTop + (above ? -step : step)));
      const end = (above ? target : max - target) <= 1;
      if (pointer && end) setResting({ edge, ...pointer, at: performance.now() });
      el.scrollTop = target;
      if (!pointer) {
        const start = Math.round(target / row);
        const index = above ? start + slots - 2 : start + 1;
        const item = el.children[index];
        const button = item instanceof HTMLButtonElement ? item : item?.querySelector<HTMLButtonElement>('[data-rail-chat]');
        button?.focus({ preventScroll: true });
      }
      return !end;
    };
    return <div className="side-chat-step nowheel" data-edge={edge} onWheel={e => {
      const el = list.current;
      if (el) el.scrollTop += e.deltaY;
    }}>
      <button type="button" data-rail-stack={edge} data-current={includesCurrent || undefined} data-type-surface="node-badge"
        disabled={held} aria-label={name} data-tooltip={held ? '' : name}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          stopPaging();
          repeated.current = false;
          const button = e.currentTarget, pointer = { x: e.clientX, y: e.clientY };
          const repeat = () => {
            if (!button.isConnected || button.disabled) return;
            repeated.current = true;
            if (page(pointer)) repeatTimer.current = window.setTimeout(repeat, 350);
          };
          repeatTimer.current = window.setTimeout(repeat, 400);
        }}
        onPointerUp={stopPaging} onPointerLeave={stopPaging} onPointerCancel={stopPaging} onLostPointerCapture={stopPaging}
        onContextMenu={e => e.preventDefault()}
        onClick={e => {
          if (!e.detail) page();
          else if (!repeated.current) page({ x: e.clientX, y: e.clientY });
        }}>
        <span aria-hidden="true" data-count={count}><Icon size={16} strokeWidth={2} /></span>
      </button>
    </div>;
  };

  const showReading = async () => {
    const { openPdfReview } = await import('../pdf-reading/review');
    if (useSideView.getState().view === view) await openPdfReview(view.owner);
  };
  const fold = sideFold(view);
  const label = t(fold.label);
  return <div className="side-chat-rail nodrag nopan" data-menu-node={view.owner} data-cursor="native" data-type-surface="canvas-geometry"
    role="toolbar" aria-label={t(cards?.length ? 'cards.panels' : reading ? 'sideChat.panels' : 'sideChat.rail')} aria-orientation="vertical" data-selection-menu="" data-export-omit=""
    ref={root} {...protect} onKeyDown={e => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled:not([data-rail-delete])')];
      const pos = buttons.indexOf(e.target as HTMLButtonElement);
      const index = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
        : (pos + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index]?.focus({ preventScroll: true });
    }}>
    <div className="side-chat-switches">
      <div className="side-chat-pages" onWheelCapture={() => { stopPaging(); setResting(null); }}
        onPointerLeave={() => setResting(null)}
        onPointerMove={e => {
          if (resting && Math.hypot(e.clientX - resting.x, e.clientY - resting.y) >= 3) setResting(null);
        }}>
        {stack('above')}
        <div className="side-chat-list tdag-noscrollbar" ref={list} data-rail-rest={resting?.edge} onScroll={closePreview}
          onFocus={e => { setResting(null); revealSwitch(e.target); }}
          onMouseDownCapture={e => { if (resting) e.preventDefault(); }}
          onClickCapture={e => {
            if (!resting) return;
            // Ignore carry-over clicks, but allow a fresh click at exactly the same coordinates.
            if (e.detail && performance.now() - resting.at < 350) {
              e.stopPropagation();
              setResting({ ...resting, at: performance.now() });
            } else setResting(null);
          }}
          data-above={hidden.above || undefined} data-below={hidden.below || undefined}>
          {reading && <button type="button" data-type-surface="node-badge" data-rail-reading=""
            aria-label={t('sideChat.reading')} data-tooltip-reveal="" aria-pressed={readingOpen} onClick={showReading}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path strokeWidth="1.95" d="M13.25 2.4H6.3Q4 2.4 4 4.7V19.3Q4 21.6 6.3 21.6H17.7Q20 21.6 20 19.3V9L13.25 2.4V7.7Q13.25 9 14.55 9H19.5" />
              <path strokeWidth="2.1" d="M8 17.1V14.3M12 17.1V10.9M16 17.1V13.5" />
            </svg>
            <span aria-hidden="true">{t('sideChat.reading')}</span>
          </button>}
          {cards?.map(file => <button key={file.id} type="button" data-type-surface="node-badge" data-rail-card={file.id}
            aria-label={file.name} data-tooltip-reveal="" aria-pressed={view.card === file.id} onClick={() => openCardRail(view.owner, file.id)}>
            <SideCardIcon {...sideChatIconProps} />
            <span aria-hidden="true">{file.name}</span>
          </button>)}
          {threads.map((thread, i) => <SideSwitch key={thread.id} thread={thread} index={i} active={thread.id === view.current}
            expanded={preview === thread.id} close={closePreview} />)}
        </div>
        {stack('below')}
      </div>
      {!isViewerMode && !source?.isLoading && <button type="button" data-type-surface="node-badge" data-rail-new=""
        aria-label={t('sideChat.new')} data-tooltip-reveal="" onClick={() => askSide(view.owner)}>
        <Plus size={17} strokeWidth={2.2} />
        <span aria-hidden="true">{t('sideChat.new')}</span>
      </button>}
    </div>
    <button type="button" data-flow-fold="" data-type-surface="node-badge" aria-label={label} data-tooltip={label} onClick={fold.run}><ChevronsRight size={15} /></button>
  </div>;
}

function SideDestination({ action, onClick }: { action: 'float' | 'dock' | 'detach'; onClick: () => void }) {
  const t = useT();
  const title = t(action === 'float' ? 'sideChat.float' : action === 'dock' ? 'sideChat.dock' : 'discussion.expand');
  return <button type="button" data-form-action={action} data-chat-detach={action === 'detach' ? '' : undefined}
    data-chat-dock={action !== 'detach' ? '' : undefined} aria-label={title} data-tooltip={title}
    onMouseDown={event => event.preventDefault()} onClick={onClick}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {action === 'float' ? <><path d="M7 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1" />
        <rect x="9" y="10" width="12.5" height="10" rx="2.4" /><path d="M12 13.5h4" /></>
        : action === 'dock' ? <><rect x="2" y="4" width="6" height="16" rx="1.65" />
          <rect x="12.5" y="4" width="9.5" height="16" rx="2" /></>
        : <><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="M12 3v2.5M12 18.5V21" />
          <path d="M10.5 3h3M10.5 21h3" strokeWidth="2.5" /></>}
    </svg>
  </button>;
}

// Restoring an existing chat must not navigate the document back to its quote.
const locatedViews = new WeakSet<SideView>();

function SideWindow({ host, view, threads, thread, saved, nested = false }: Mounted & {
  thread: SideThread; saved?: number; nested?: boolean;
}) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  const [options, setOptions] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: options, refs: [trigger, menu], onDismiss: () => setOptions(false) });
  const flow = useReactFlow();
  const near = nested || view.mode === 'passage';
  useSidePassages(panel, thread, threads, !near);
  const { owner } = view;
  const below = useRef<boolean | null>(null);
  const answered = !!thread.turns[0].node.data.question;
  const dismiss = () => {
    if (nested && thread.parent) showSide(owner, thread.parent);
    else if (near) closeSide();
    else minimizeSide(owner);
  };
  useDismissableLayer({
    open: true, refs: [panel], priority: nested ? -.1 : near ? -.25 : -.5,
    onDismiss: dismiss, restoreFocus: false, dismissOnOutside: near,
    ignoreOutside: e => e.target instanceof Element && !!e.target.closest(
      '[data-flow-actions],[data-menu-node],[data-question-tools-popup],[data-model-picker-panel],[data-agent-model-options],[data-node-model-picker],[data-model-connection-panel],[data-selection-menu],[data-question-attachment-dialog],[data-recall-menu],[data-attachment-menu]'),
  });

  useLayoutEffect(() => {
    if (!thread.mark || (thread.parent && !near) || !!view.child !== nested || locatedViews.has(view)) return;
    locatedViews.add(view);
    showPassage(host, thread);
  }, [host, near, nested, thread, view]);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const anchor = nested ? host.querySelector<HTMLElement>('[data-side-placement="left"]') : host;
    if (!anchor) return;
    const source = sideSource(host, thread);
    let range = passageRange(source, thread);
    if (range && !thread.parent && !thread.mark?.htmlAnchor && CSS.highlights) CSS.highlights.set('side-focus', new Highlight(range));
    if (!near) below.current = null;
    const place = () => {
      if (!near || !el.isConnected) return;
      if (range && (!range.startContainer.isConnected || range.collapsed)) range = passageRange(source, thread);
      const box = host.getBoundingClientRect(), frame = anchor.getBoundingClientRect();
      const zoom = box.width / host.offsetWidth || 1;
      const r = range && canvasRect(source, range.getBoundingClientRect());
      if (below.current == null) {
        const bounds = host.closest('.react-flow')?.getBoundingClientRect();
        const limits = passageLimits(bounds?.height ?? innerHeight);
        const origin = bounds?.top ?? 0;
        below.current = !r || origin + limits.bottom - r.bottom >=
          Math.min((el.offsetHeight + 10) * zoom, r.top - origin - limits.top);
      }
      const x = r ? (r.left - frame.left) / zoom : frame.width / (2 * zoom);
      const left = Math.min(Math.max(x - 22, 12), Math.max(12, frame.width / zoom - el.offsetWidth - 12));
      const y = r ? (below.current ? r.bottom : r.top) : frame.top + frame.height / 2;
      el.style.left = ((frame.left - box.left) / zoom + left) + 'px';
      el.style.setProperty('--passage-y', ((y - frame.top) / zoom + (below.current ? 10 : -el.offsetHeight - 10)) + 'px');
    };
    const observer = new ResizeObserver(place);
    if (near) {
      for (const item of [host, el, anchor, source, source?.closest('.conversation-split-answer,.branch-log')]) {
        if (item) observer.observe(item);
      }
      anchor.addEventListener('scroll', place, true);
      place();
    }
    return () => {
      observer.disconnect();
      anchor.removeEventListener('scroll', place, true);
      if (near) {
        el.style.removeProperty('left');
        el.style.removeProperty('--passage-y');
      }
      if (!thread.parent) CSS.highlights?.delete('side-focus');
    };
  }, [near, host, thread, nested, answered]);

  useRevealSide(panel, host, view, near, nested);

  const locate = () => {
    if (thread.parent && !nested) {
      showSide(owner, thread.parent);
      requestAnimationFrame(() => showPassage(host, thread));
    } else showPassage(host, thread);
  };
  const morph = () => {
    if (!near && thread.parent) showSide(owner, thread.parent, 'dock', false, thread.id);
    else showSide(owner, thread.id, near ? 'dock' : 'passage');
  };
  const detach = () => {
    const id = detachSide(thread.id);
    if (!id) return;
    closeSide();
    // The next click belongs to the revealed branch. A lingering selection
    // on the former owner would consume it as a deselection gesture.
    useStore.getState().setSelectedNodeId(id);
    requestAnimationFrame(() => void flow.fitView({ nodes: [{ id }], maxZoom: 1, padding: .25, duration: motionDuration(160) }));
  };
  const closeLabel = t('sideChat.closePopup');
  const onCard = !!thread.edge.data?.sideDiscussionRoot;
  return <SideChatFrame {...{ host, panel, owner, saved, near, nested, answered }} branch={thread.id}>
    <SideDiscussionEditor thread={thread}>{({ begin, saved, savedRevision, canRevise, completed, busy, pending, stop }) => <>
    <div className="side-chat-head" data-type-surface="conversation" data-has-goals={canRevise && completed || undefined}>
      {pending ? <div className="discussion-running" role="status">
        <Loader2 className="animate-spin" size={15} aria-hidden />
        {t('discussion.generating')}
        <button type="button" data-discussion-stop="" onClick={stop}>{t('actions.stop')}</button>
      </div> : <>
      <div className="side-chat-destinations text-compact-action">
        {!isViewerMode && <button type="button" data-open-card="" disabled={busy} aria-label={t('cards.create')}
          data-tooltip={t('cards.create')} onClick={() => void makeCard(view, thread.id)}>
          <SideCardIcon {...sideChatIconProps} />
          <span>{t('cards.create')}</span>
        </button>}
        {!isViewerMode && (!onCard || completed || saved) && <button type="button" data-side-organize="" disabled={busy}
          aria-label={t(onCard ? 'discussion.again' : 'discussion.organize')}
          data-has-draft={saved || undefined} data-tooltip={t(saved ? 'discussion.resume' : onCard ? 'discussion.againHint' : 'discussion.branchHint')}
          onClick={() => begin(completed || saved ? 'summary' : 'manual')}>
          {onCard ? <SquarePen size={15} strokeWidth={1.75} aria-hidden /> : <SideBranchIcon {...sideChatIconProps} />}
          <span>{t(onCard ? 'discussion.again' : 'discussion.organize')}</span>
        </button>}
        {canRevise && (completed || savedRevision) && <button type="button" disabled={busy} data-side-revise=""
          aria-label={t('discussion.acceptUpdate')} data-has-draft={savedRevision || undefined}
          data-tooltip={t(savedRevision ? 'discussion.resume' : 'discussion.updateHint')} onClick={() => begin('revise')}>
          <SquarePen size={15} strokeWidth={1.75} aria-hidden /><span className="sr-only">{t('discussion.acceptUpdate')}</span>
        </button>}
      </div>
      <SideChatStop thread={thread} />
      <SideDestination action={near ? 'dock' : 'float'} onClick={morph} />
      {!near && thread.mark && <button type="button" data-chat-locate="" aria-label={t('sideChat.locate')} data-tooltip={t('sideChat.locate')}
        onClick={locate}><LocateFixed size={16} /></button>}
      <button type="button" ref={trigger} data-side-options="" aria-label={t('discussion.options')} aria-expanded={options}
        data-tooltip={t('discussion.options')} onClick={() => setOptions(value => !value)}><Ellipsis size={16} /></button>
      </>}
      {near && <button type="button" data-chat-hide="" aria-label={closeLabel} data-tooltip={closeLabel} onClick={dismiss}><X size={16} /></button>}
    </div>
    {options && <div ref={menu} className="discussion-options text-control" data-selection-menu="" data-type-surface="conversation"
      role="group" aria-label={t('discussion.options')}>
      {answered && <button type="button" disabled={busy} data-side-custom="" onClick={() => { setOptions(false); begin('custom'); }}>{t('discussion.custom')}</button>}
      <button type="button" disabled={busy} data-side-manual="" onClick={() => { setOptions(false); begin('manual'); }}>{t('discussion.manual')}</button>
      {!onCard && <button type="button" disabled={busy} data-chat-detach="" onClick={detach}>
        {t('discussion.expand')}</button>}
      {thread.mark && <button type="button" data-discussion-locate="" onClick={() => { setOptions(false); locate(); }}>
        {t('sideChat.locate')}</button>}
    </div>}
    <SideChatBody thread={thread} near={near} focusRequest={view.focus === thread.id ? view : undefined} onUse={id => begin('turn', id)} />
    </>}</SideDiscussionEditor>
  </SideChatFrame>;
}

function MountedSideChats({ host, view, reading }: { host: HTMLElement; view: SideView; reading: boolean }) {
  const nodes = useStore(s => s.nodes), edges = useStore(s => s.edges);
  const threads = useMemo(() => sideThreads(nodes, edges).filter(thread => thread.surface === view.owner), [nodes, edges, view.owner]);
  const current = threads.find(thread => thread.id === view.current);
  const child = view.child && threads.find(thread => thread.id === view.child && thread.parent === view.current);
  const data = nodes.find(n => n.id === view.owner)?.data;
  const saved = data?.sideChatWidth;
  const card = data?.sideCards?.find(file => file.id === view.card);
  const rail = view.mode === 'dock' || view.mode === 'rail';
  useLayoutEffect(() => {
    if ((!current && view.current) || (view.card && !card) || (!reading && (view.reading || (!threads.length && !data?.sideCards?.length)))) closeSide();
  }, [current, view, threads.length, reading, card, data?.sideCards?.length]);
  useLayoutEffect(() => {
    if (!rail) return;
    // Hold port clearance for this opening, even if the route changes during a drag.
    host.toggleAttribute('data-side-port-space', !!host.querySelector('.tdag-port-used[data-connection-side="left"]'));
    const head = host.querySelector<HTMLElement>('.thought-node-header, .material-header');
    const sync = () => {
      if (!head) return;
      const height = Math.max(36, Math.min(64, head.offsetHeight + 1));
      host.style.setProperty('--side-head-height', height + 'px');
    };
    const observer = new ResizeObserver(sync);
    if (head) observer.observe(head);
    sync();
    return () => { observer.disconnect(); host.removeAttribute('data-side-port-space'); host.style.removeProperty('--side-head-height'); };
  }, [host, rail]);
  useLayoutEffect(() => {
    host.setAttribute('data-side-chat-open', view.mode);
    return () => host.removeAttribute('data-side-chat-open');
  }, [host, view.mode]);

  return createPortal(<>
    {rail && <SideRail {...{ host, view, threads, reading }} />}
    {card && <div className="contents" data-side-card-host="" data-type-surface="conversation">
      <Suspense fallback={null}><CardWorkspace {...{ host, view, threads, saved, card }} /></Suspense>
    </div>}
    {current && <SideWindow key={current.id} {...{ host, view, threads, saved }} thread={current} />}
    {child && <SideWindow key={child.id} {...{ host, view, threads }} thread={child} nested />}
  </>, host);
}

// Keep the open document mounted when the canvas hides its source node.
export function CardStudioHost() {
  const view = useSideView(s => s.view?.studio ? s.view : null);
  const nodes = useStore(s => view ? s.nodes : null);
  const edges = useStore(s => view ? s.edges : null);
  const threads = useMemo(() => view && nodes && edges
    ? sideThreads(nodes, edges).filter(thread => thread.surface === view.owner) : [], [view, nodes, edges]);
  if (!view) return null;
  return <div className="contents" data-side-card-host="" data-type-surface="conversation">
    <Suspense fallback={null}>
      <CardWorkspace view={view} threads={threads} current={threads.find(thread => thread.id === view.current)} />
    </Suspense>
  </div>;
}

// Only the active owner observes the thread graph. The node wrapper supplies
// transient drag translation, selection stacking, scale and live dimensions.
export function SideChatSlot({ id, reading = false }: { id: string; reading?: boolean }) {
  const view = useSideView(s => s.view?.owner === id && !s.view.studio ? s.view : null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const bind = useCallback((el: HTMLSpanElement | null) => {
    setHost(el?.closest<HTMLElement>('.react-flow__node') ?? null);
  }, []);
  if (!view) return null;
  return <>
    <span hidden ref={bind} />
    {host && <MountedSideChats view={view} host={host} reading={reading} />}
  </>;
}
