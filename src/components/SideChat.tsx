import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useInternalNode, useStore as useFlowStore } from '@xyflow/react';
import type { SideChatThread } from '../types';
import { useStore } from '../store';
import { editSideChats } from '../store/side-chats';
import { useSessionDraft } from '../lib/use-session-draft';
import { ArrowLeft, ArrowUp, ChevronDown, Loader2, LocateFixed, MessageCircleMore, Quote, Settings, Square, TextSelect, Trash2, X } from 'lucide-react';
import { locateChatSource } from '../lib/side-chat-marks';
import { showThread, useChatRequest as useRequest, type ChatTarget as Target } from '../lib/side-chat-request';
import { fmt, useT } from '../i18n';
import { displayModelName } from '../lib/model-sources';
import { askSideChat, sideChatModels, useSideChatPreferences } from '../lib/side-chat';
import { isPassageTarget, pickChatPassage } from '../lib/side-chat-selection';
import { confirmDeletion, toast, useUiStore } from '../lib/ui-store';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useCanvasToolCard, useCanvasToolCards } from '../lib/use-canvas-tool-card';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useModels } from '../lib/use-models';
import { restoreCanvasToolbarFocus } from '../lib/use-responsive-canvas-header';
import { sideChatWidth, useSideChatPosition } from '../lib/use-side-chat-position';
import { generateId, isImeComposing } from '../utils';
import { Markdown } from './Markdown';
import { MessageCopyButton } from './ui/ResponseActions';
import SideChatSettings from './ui/SideChatSettings';
import './SideChat.css';

const tool = 'side-chat';
const suggestions = ['explain', 'example', 'summarize'] as const;
const close = () => useRequest.setState({ trigger: null, target: null });
const insideTrigger = (event: PointerEvent) => event.target instanceof Element
  && !!event.target.closest('[data-side-chat-entry], [data-node-chats], [data-chat-mark]');

export function SideChatButton({ location = 'toolbar', onChoose }: {
  location?: 'toolbar' | 'menu' | 'reader'; onChoose?: () => void;
}) {
  const t = useT();
  const active = useCanvasToolCards(s => s.active?.name === tool);
  const menu = location === 'menu';
  const toolbar = location === 'toolbar';
  return <button type="button" data-side-chat-entry={location} data-export-omit="run"
    aria-label={t('settings.sideChat')} aria-expanded={active} aria-controls={active ? tool : undefined}
    data-tooltip={toolbar ? t('settings.sideChat') : undefined} data-tooltip-icon-only={toolbar || undefined}
    className={menu ? 'w-full text-left px-3 py-2 text-control text-ink hover:bg-wash flex items-center gap-2.5'
      : toolbar ? 'canvas-toolbar-button canvas-toolbar-secondary canvas-toolbar-icon' : 'canvas-toolbar-button'}
    onClick={event => {
      onChoose?.();
      if (active) useCanvasToolCards.getState().active?.suspend();
      else useRequest.setState({ trigger: event.currentTarget, target: null });
    }}>
    <MessageCircleMore size={menu ? 14 : 16} strokeWidth={1.75} aria-hidden className={menu ? 'text-ink-faint shrink-0' : undefined} />
    {menu ? t('settings.sideChat') : toolbar && <span className="canvas-toolbar-label">{t('settings.sideChat')}</span>}
  </button>;
}

// The window follows the owner in canvas coordinates. The header remains
// available even when a source passage is no longer visible.
export default memo(function SideChat({ projectId }: { projectId: string | null }) {
  const t = useT();
  const { trigger, target, recent } = useRequest();
  const picker = useRef<HTMLDivElement>(null);
  const open = useCanvasToolCard(tool, !!trigger, close);
  const picking = open && !target;
  const dock = useCanvasPanelPosition(picking);
  const chats = useStore(s => target ? s.nodes.find(n => n.id === target.nodeId)?.data.sideChats : undefined);
  const current = chats?.find(chat => chat.id === target?.id);
  const resume = useStore(s => picking && recent
    && s.nodes.find(n => n.id === recent.nodeId)?.data.sideChats?.some(chat => chat.id === recent.id) ? recent : null);
  const dismiss = () => { close(); restoreCanvasToolbarFocus(trigger); };

  useDismissableLayer({
    open: picking, refs: [picker], restoreFocus: false,
    ignoreOutside: event => isPassageTarget(event.target) || insideTrigger(event),
    onDismiss: reason => reason === 'escape' ? dismiss() : close(),
  });
  useLayoutEffect(() => () => useRequest.setState({ trigger: null, target: null, recent: null }), []);
  useLayoutEffect(() => {
    if (!picking) return;
    return pickChatPassage((passage, anchors) => {
      const { nodeId, offset, column } = passage;
      const zoom = passage.projection ?? 1;
      const chat: SideChatThread = {
        // Align the quote row of a new chat with the selected line.
        id: generateId(), passage: passage.text, anchors, turns: [], offset: offset === undefined ? 48 : Math.max(0, offset - 50 / Math.max(1, zoom)),
        side: offset !== undefined && column && column.left > window.innerWidth - column.right
          && window.innerWidth - column.right < (sideChatWidth + 16) * zoom + 12 ? 'left' : 'right',
      };
      if (!editSideChats(projectId, nodeId, chats => [...chats, chat])) return;
      showThread({ nodeId, id: chat.id, reader: offset === undefined ? passage : undefined });
    });
  }, [picking, projectId]);
  useLayoutEffect(() => {
    if (target && !current) close();
  }, [target, current]);

  const editor = open && target && current
    ? <SideChatWindow key={JSON.stringify([target.nodeId, target.id])} projectId={projectId}
        target={target} chat={current} chats={chats!} dismiss={dismiss} />
    : null;
  return <>
    {picking && createPortal(<div ref={picker} id={tool} data-side-chat="pick" data-selection-menu data-type-surface="portal"
      className="side-chat-picker fixed flex items-center gap-2 rounded-panel border border-line bg-card text-control text-ink shadow-lg"
      style={dock}>
      <TextSelect className="text-accent shrink-0" size={16} strokeWidth={1.75} />
      <div className="flex flex-1 flex-wrap items-center gap-x-3">
        <span role="status">{t('sideChat.pick')}</span>
        {resume && <button type="button" data-side-chat-resume className="text-accent hover:underline min-h-8"
          onClick={() => showThread(trigger?.closest('[data-material-reader], [data-focus-panel]') ? resume : { ...resume, reader: undefined })}>{t('sideChat.resume')}</button>}
      </div>
      <button type="button" className="canvas-toolbar-button" aria-label={fmt(t('common.closeNamed'), { name: t('settings.sideChat') })}
        onClick={dismiss}><X size={16} strokeWidth={1.75} /></button>
    </div>, document.body)}
    {editor && target && current && (target.reader ? createPortal(editor, document.body)
      : <AttachedChat nodeId={target.nodeId} chat={current}>{editor}</AttachedChat>)}
  </>;
});

export function AttachedChat({ nodeId, chat, children }: { nodeId: string; chat: SideChatThread; children: ReactNode }) {
  const node = useInternalNode(nodeId);
  const canvas = useFlowStore(s => s.domNode);
  if (!canvas || !node || node.hidden) return null;
  const { x, y } = node.internals.positionAbsolute;
  const width = node.measured.width ?? node.width ?? 0;
  const height = node.measured.height ?? node.height ?? 0;
  const left = chat.side === 'left' ? x : x + width;
  const top = y + Math.max(0, Math.min(chat.offset, height - 32));
  return createPortal(
    <div data-side-chat-projection={chat.id} data-type-surface="canvas-geometry"
      className="side-chat-projection absolute inset-0 pointer-events-none origin-top-left">
      <div data-side-chat-side={chat.side} className="absolute" style={{ left, top }}>
        <div className="side-chat-sheet nodrag nopan nowheel" data-type-surface="canvas-object" style={{ width: sideChatWidth }}>
          {children}
        </div>
      </div>
    </div>, canvas);
}

export function SideChatWindow({ projectId, target, chat, chats, dismiss }: {
  projectId: string | null; target: Target; chat: SideChatThread; chats: SideChatThread[]; dismiss: () => void;
}) {
  const t = useT();
  const { nodeId, id, reader } = target;
  const { turns, passage } = chat;
  const [settings, setSettings] = useState(false);
  const [draft, setDraft] = useSessionDraft(JSON.stringify(['side-chat', projectId, nodeId, id]));
  const [partial, setPartial] = useState<string | null>(null);
  const [error, setError] = useState('');
  const run = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const settingsBody = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const busy = partial !== null;
  const stop = () => {
    run.current?.abort();
    run.current = null;
    setPartial(null);
  };
  const { dragging, ...drag } = useSideChatPosition(panel, reader, nodeId, chat, position => {
    editSideChats(projectId, nodeId, chats => chats.map(c => c.id === id ? { ...c, ...position } : c));
  });
  const prefs = useSideChatPreferences(s => s.saved);
  const selected = useUiStore(s => s.selectedModel);
  const { model } = sideChatModels(useModels(), selected, prefs.model);
  const modelLabel = model ? displayModelName(model.id, model.name) : t('sideChat.model');
  const back = () => setSettings(false);
  const remove = async () => {
    if (!await confirmDeletion({ title: t('sideChat.end'), message: t('sideChat.removeConfirm') })) return;
    if (!panel.current) return;
    stop();
    editSideChats(projectId, nodeId, chats => chats.filter(c => c.id !== id));
    dismiss();
  };
  useDismissableLayer({
    open: true, refs: [panel], restoreFocus: false,
    ignoreOutside: event => !!useUiStore.getState().confirmRequest || insideTrigger(event)
      || (!reader && event.target instanceof Element && (event.target.matches('.react-flow__pane')
        || !!event.target.closest('.react-flow__controls, .react-flow__minimap, .drag-handle'))),
    onDismiss: reason => reason === 'escape' ? dismiss() : close(),
  });
  useDismissableLayer({ open: settings, refs: [panel], restoreFocus: false, onDismiss: back });
  useLayoutEffect(() => () => {
    run.current?.abort();
    run.current = null;
  }, []);
  useLayoutEffect(() => {
    if (settings) settingsBody.current?.querySelector('select')?.focus({ preventScroll: true });
    else {
      input.current?.focus({ preventScroll: true });
      follow.current = true;
    }
  }, [settings, busy]);
  useLayoutEffect(() => {
    const el = log.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [turns, partial, settings, error]);

  const send = async () => {
    const question = draft.trim();
    if (!question || !passage || run.current || !model) return;
    const current = new AbortController();
    run.current = current;
    setError('');
    setPartial('');
    follow.current = true;
    try {
      const answer = await askSideChat(passage, question, turns, prefs, model.id, current.signal,
        text => { if (run.current === current) setPartial(text); });
      if (run.current !== current) return;
      const saved = editSideChats(projectId, nodeId, chats => {
        // An undo while streaming may have removed the source question.
        if (chats.find(c => c.id === id)?.turns !== turns) return chats;
        return chats.map(c => c.id === id ? { ...c, turns: [...turns, { question, answer }] } : c);
      });
      if (saved) setDraft('');
      else setError(t('sideChat.interrupted'));
    } catch (e) {
      if (run.current === current) setError(e instanceof Error ? e.message : t('common.generationFailed'));
    } finally {
      if (run.current === current) {
        run.current = null;
        setPartial(null);
      }
    }
  };

  return <div ref={panel} data-type-surface={reader ? 'reading' : 'side-chat-reading'} id={tool} data-side-chat="window" data-selection-menu
    className={`side-chat-window flex flex-col rounded-panel border border-line bg-card text-ink ${reader ? 'fixed shadow-lg' : 'shadow-md'}`}
    role="dialog" aria-label={t('settings.sideChat')}>
    <header className="flex items-center gap-1 ps-3 pe-2 py-1.5 shrink-0 select-none" data-cursor={dragging ? 'dragging' : 'draggable'} {...drag}>
      {settings ? <button type="button" className="canvas-toolbar-button" onClick={back} aria-label={t('sideChat.back')}>
        <ArrowLeft size={16} strokeWidth={1.75} />
      </button> : <MessageCircleMore className="mx-1 text-accent shrink-0" size={17} strokeWidth={1.75} aria-hidden />}
      <h3 className="text-title font-semibold">{t(settings ? 'sideChat.settings' : 'settings.sideChat')}</h3>
      {!settings && chats.length > 1 && <div className="relative flex items-center gap-1 px-1 h-8 text-control text-ink-muted rounded-control hover:bg-wash focus-within:outline-2 focus-within:outline-accent">
        <span aria-hidden>{chats.indexOf(chat) + 1}/{chats.length}</span><ChevronDown size={14} aria-hidden />
        <select data-chat-switch aria-label={t('sideChat.switch')} disabled={busy} className="absolute inset-0 w-full opacity-0"
          value={id} onChange={event => showThread({ nodeId, id: event.target.value, reader })}>
          {chats.map((item, index) => <option key={item.id} value={item.id}>
            {index + 1} · {(item.turns[0]?.question || item.passage).slice(0, 48)}
          </option>)}
        </select>
      </div>}
      <div className="flex-1" />
      {!settings && <>
        <button type="button" className="canvas-toolbar-button" disabled={busy} aria-label={t('sideChat.reselect')}
          onClick={() => useRequest.setState({ target: null })}><TextSelect size={16} strokeWidth={1.75} /></button>
        <button type="button" className="canvas-toolbar-button" aria-label={t('sideChat.end')}
          onClick={() => void remove()}>
          <Trash2 size={15} strokeWidth={1.75} />
        </button>
      </>}
      <button type="button" className="canvas-toolbar-button" aria-label={t('sideChat.collapse')}
        onClick={dismiss}><X size={16} strokeWidth={1.75} /></button>
    </header>
    {settings ? <div ref={settingsBody} className="min-h-0 overflow-auto overscroll-contain p-4 pt-1">
      <SideChatSettings onBack={back} />
    </div> : <>
      <div className="side-chat-source flex items-start gap-2 shrink-0 ps-4 pe-2 py-1 mb-3">
        <Quote size={15} strokeWidth={1.75} aria-hidden className="text-accent shrink-0 mt-2" />
        <blockquote data-side-chat-quote data-cursor="text" aria-label={t('sideChat.quote')}
          className="flex-1 min-w-0 whitespace-pre-wrap overflow-auto overscroll-contain text-ink text-body py-0.5">
          {passage}
        </blockquote>
        <button type="button" className="canvas-toolbar-button" data-chat-locate aria-label={t('sideChat.locate')}
          data-tooltip={t('sideChat.locate')} onClick={() => {
            if (!locateChatSource(nodeId, chat, !!reader)) toast('info', t('sideChat.unavailable'));
          }}><LocateFixed size={15} strokeWidth={1.75} /></button>
      </div>
      {(turns.length > 0 || busy) && <div ref={log} role="log" aria-busy={busy}
        className="side-chat-log overflow-y-auto overscroll-contain px-4 space-y-3 text-body min-h-0"
        onScroll={event => {
          const el = event.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}>
        {(busy ? [...turns, { question: draft.trim(), answer: partial }] : turns).map(({ question, answer }, i) =>
          <div key={i} className="space-y-2">
            <div data-cursor="text" className="conversation-user-message ms-auto whitespace-pre-wrap">{question}</div>
            {answer ? <div data-cursor="text" className="markdown-body text-body" data-side-chat-answer>
              <Markdown diagrams={i === turns.length ? 'deferred' : undefined}>{answer}</Markdown>
            </div> : <div role="status" className="flex gap-2 items-center text-control text-ink-muted">
              <Loader2 size={14} className="animate-spin" />{t('common.thinking')}
            </div>}
            {i < turns.length && <MessageCopyButton kind="response" text={answer} />}
          </div>)}
      </div>}
      {!turns.length && !busy && !draft && <div className="flex flex-wrap gap-1.5 px-4 mb-3" data-side-chat-suggestions>
        {suggestions.map(action => <button type="button" key={action}
          className="rounded-control border border-line text-control text-ink-muted px-2.5 py-1 hover:bg-wash hover:text-ink"
          onClick={() => { setDraft(t(`sideChat.${action}Q`)); input.current?.focus(); }}>
          {t(action === 'example' ? 'sideChat.exampleAction' : `sideChat.${action}`)}
        </button>)}
      </div>}
      <div className="shrink-0 px-3 pb-3" data-side-chat-composer>
        {error && <div role="alert" className="editor-error mb-2 overflow-auto">{error}</div>}
        {!model && <button type="button" className="text-control text-accent hover:underline mb-2" onClick={() => setSettings(true)}>
          {t('sideChat.noModel')}
        </button>}
        <div data-editor-frame="composer">
          <textarea ref={input} data-editor="embedded" rows={1} data-side-chat-input
            placeholder={t(turns.length || busy ? 'common.followUp' : 'sideChat.placeholder')}
            aria-label={t('sideChat.placeholder')} disabled={busy} value={busy ? '' : draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || isImeComposing(event)) return;
              event.preventDefault();
              void send();
            }} />
          <div className="flex items-center justify-between gap-2 mt-1">
            <button type="button" disabled={busy} className="flex min-w-0 items-center gap-1.5 h-8 text-control text-ink-muted hover:text-accent disabled:opacity-60"
              data-side-chat-options aria-label={t('sideChat.settings')} aria-description={modelLabel}
              onClick={() => setSettings(true)}>
              <Settings size={15} strokeWidth={1.75} className="shrink-0" />
              <span className="shrink-0">{t('sideChat.settings')}</span>
              {model && <span className="truncate" data-tooltip={modelLabel} data-tooltip-overflow>· {modelLabel}</span>}
            </button>
            {busy ? <button type="button" onClick={stop} aria-label={t('actions.stop')} data-side-chat-stop
              className="size-8 rounded-control bg-ink text-card shrink-0 grid place-items-center"><Square size={13} fill="currentColor" /></button>
              : <button type="button" disabled={!draft.trim() || !model} aria-label={t('common.send')}
                aria-keyshortcuts="Control+Enter Meta+Enter" data-tooltip={fmt(t('canvas.shortcutHint'), { action: t('common.send'), shortcut: 'Ctrl/⌘ + Enter' })}
                className="size-8 rounded-control bg-action hover:bg-action-strong text-white disabled:opacity-30 shrink-0 grid place-items-center"
                data-side-chat-send onClick={() => void send()}><ArrowUp size={18} strokeWidth={2} /></button>}
          </div>
        </div>
      </div>
    </>}
  </div>;
}
