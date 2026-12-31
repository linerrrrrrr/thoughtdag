import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useReactFlow } from '@xyflow/react';
import { diffLines } from 'diff';
import { ArrowLeft, Loader2, MessagesSquare, RefreshCw, SlidersHorizontal, Undo2 } from 'lucide-react';
import { fmt, useI18n, useT, type Lang } from '../../i18n';
import { SideBranchIcon, sideChatIconProps } from '../../lib/ui-icons';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { hashContext } from '../../store/context-builder';
import { sameGraph } from '../../store/slices/history';
import type { ThoughtNode } from '../../types';
import { handleCanvasPanelKeyDown } from '../../lib/canvas-shortcuts';
import { useCanvasToolCards } from '../../lib/canvas-tool-card-store';
import { motionDuration } from '../../lib/motion';
import { nodeDraftKey } from '../../lib/node-draft-key';
import { sideThreads, type SideThread } from '../../lib/side-chat';
import { distillSide, sideDistillInput, sideDistillMaterials, sideDistillMessages, sideDistillTurns,
  useSideDistillModel, type SideDistillResult } from '../../lib/side-chat-distill';
import { canReviseCurrent, discussionSource, discussionVersions, saveSideDiscussion } from '../../lib/side-discussion';
import { toast, useUiStore } from '../../lib/ui-store';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { closeSide, showSide, useSideView } from './side-chat-view';
import { SideStudio, StudioTools } from './SideStudio';
import SideChatBody from './SideChatBody';
import { SideChatStop } from './SideChatQueue';
import './SideDiscussionEditor.css';

interface Draft {
  revise: boolean;
  focus: string;
  focusNodeId?: string;
  materialIds: string[];
  question: string;
  answer: string;
  stamp?: string;
  result?: SideDistillResult;
}

type Action = 'summary' | 'revise' | 'custom' | 'manual' | 'turn';
interface SummaryActions {
  begin: (action: Action, turnId?: string) => void;
  canRevise: boolean;
  completed: boolean;
  saved: boolean;
  savedRevision: boolean;
  busy: boolean;
  pending: boolean;
  stop: () => void;
}

function snapshot(value: Draft, thread: SideThread, source: ThoughtNode, owner: ThoughtNode, language: Lang) {
  const input = sideDistillInput(thread, source, value.focus, value.focusNodeId, value.materialIds, value.revise, language);
  const versions = discussionVersions(thread, input);
  const stamp = hashContext([{ role: 'user', content: JSON.stringify([input, versions, thread.owner,
    thread.surface, !!thread.edge.data?.sideDiscussionRoot, owner.data.responseIndex, owner.data.question, owner.data.response]) }]);
  return { stamp, input, versions };
}

/** New branches keep the conversation beside the draft. Revisions stay in the source panel. */
export function SideDiscussionEditor({ thread, children }: {
  thread: SideThread; children: (actions: SummaryActions) => ReactNode;
}) {
  const t = useT();
  const language = useI18n(s => s.lang);
  const flow = useReactFlow();
  const projectId = useProjects(s => s.activeId);
  const switching = useProjects(s => s.switching);
  const key = nodeDraftKey('side-discussion', projectId, thread.id, thread.owner);
  const reviseKey = nodeDraftKey('side-revision', projectId, thread.id, thread.owner);
  const saved = useUiStore(s => s.drafts[key]);
  const savedRevision = useUiStore(s => s.drafts[reviseKey]);
  const owner = useStore(s => s.nodes.find(n => n.id === thread.owner))!;
  const source = useStore(s => discussionSource(thread, s.nodes))!;
  const onCard = !!thread.edge.data?.sideDiscussionRoot;
  const scope = onCard ? owner.data.sideDiscussion : undefined;
  const canRevise = canReviseCurrent(thread, owner);
  const busy = switching || owner.data.isLoading || thread.turns.some(({ node }) => node.data.isLoading);
  const [draft, setDraft] = useState<Draft>();
  const [adjust, setAdjust] = useState(false);
  const [prior, setPrior] = useState<Draft>();
  const [working, setWorking] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState('');
  const [preferred, setPreferred] = useState<string>();
  const [full, setFull] = useState(false);
  const studio = useRef<HTMLDivElement>(null);
  const { models, model, selected } = useSideDistillModel(preferred);
  const panel = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const feedback = useRef<string | null>(null);
  const turns = useMemo(() => sideDistillTurns(thread), [thread]);
  const files = useMemo(() => adjust ? sideDistillMaterials(thread, source) : [], [thread, source, adjust]);

  const active = !!draft;
  const pending = working && !active;
  const updating = !!draft && (draft.revise || onCard);
  const branching = active && !updating;
  const original = owner.data.response;
  const changes = useMemo(() => !adjust && updating && draft?.answer !== undefined && original !== draft.answer
    ? diffLines(original, draft.answer, { maxEditLength: 500, timeout: 16 }) : undefined,
  [adjust, updating, draft?.answer, original]);
  const current = useMemo(() => draft && snapshot(draft, thread, source, owner, language),
    // Editing the question or answer does not change the input snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, draft?.focus, draft?.focusNodeId, draft?.materialIds, draft?.revise, thread, source, owner, language]);

  useLayoutEffect(() => {
    if (switching) stop();
    return () => { controller.current?.abort(); };
  }, [projectId, thread.id, switching]);
  // Locate the first change when a preview opens, never while the user types.
  useLayoutEffect(() => {
    const el = content.current;
    if (working || adjust || !updating || !el) return;
    const first = el.querySelector<HTMLElement>('[data-discussion-change]');
    if (!first || el.querySelector('[data-discussion-stale]')) { el.scrollTop = 0; return; }
    const scale = el.getBoundingClientRect().height / el.offsetHeight || 1;
    const start = el.scrollTop + (first.getBoundingClientRect().top - el.getBoundingClientRect().top) / scale;
    el.scrollTop = start > el.clientHeight * .65 ? start - el.clientHeight * .35 : 0;
  }, [working, adjust, comparing, updating, draft?.result]);
  function stop() {
    controller.current?.abort();
    controller.current = null;
    setWorking(false);
  }
  function leave(discard = false) {
    stop();
    setFull(false);
    if (draft) useUiStore.getState().setDraft(draft.revise ? reviseKey : key, discard ? '' : JSON.stringify(draft));
    setDraft(undefined);
    setComparing(false);
    setPrior(undefined);
    setError('');
    setAdjust(false);
  }
  function back(discard = false) {
    if (comparing) {
      setComparing(false);
    } else if (adjust && draft?.stamp && !working) {
      setAdjust(false);
      setError('');
    } else leave(discard);
  }
  useDismissableLayer({ open: active || pending, refs: [panel, controls, studio], modal: branching, restoreFocus: false,
    onDismiss: reason => pending ? stop() : reason === 'escape' ? back(true) : leave() });

  async function generate(value: Draft) {
    if (busy || controller.current) return;
    setError('');
    if (!model || !turns.length) {
      setDraft(value);
      setError(t(!model ? 'discussion.noModel' : 'discussion.noTurns'));
      setAdjust(true);
      return;
    }
    const { input, stamp } = snapshot(value, thread, source, owner, language);
    const task = new AbortController();
    controller.current = task;
    setWorking(true);
    try {
      const result = await distillSide(input, model, task.signal);
      if (task.signal.aborted) return;
      if (result.status === 'draft') {
        // A model reply can only populate the local editor. Adoption is a separate user event.
        if (value.stamp) setPrior(value);
        setDraft({ ...value, result, stamp, question: result.question, answer: result.answer });
        setAdjust(false);
      } else {
        setDraft({ ...value, result });
        setAdjust(true);
      }
    } catch (reason) {
      if (task.signal.aborted) return;
      setDraft(value);
      setError(reason instanceof Error ? reason.message : String(reason));
      setAdjust(true);
    } finally {
      if (controller.current === task) { controller.current = null; setWorking(false); }
    }
  }

  function begin(action: Action, turnId?: string) {
    if (busy || controller.current) return;
    const revise = action === 'revise';
    if (revise && !canRevise) return;
    const stored = revise ? savedRevision : saved;
    const existing: Draft | undefined = stored ? JSON.parse(stored) : undefined;
    if (existing && action !== 'turn' && action !== 'manual') {
      setDraft(existing);
      setAdjust(action === 'custom' || !existing.stamp);
      return;
    }
    const turn = turns.find(item => item.node.id === turnId)?.node;
    const preview = action === 'summary' || action === 'revise';
    const previousScope = turn || action === 'manual' ? undefined : scope;
    const value: Draft = {
      revise, focus: previousScope?.focus ?? '', focusNodeId: turnId ?? previousScope?.focusNodeId,
      materialIds: previousScope?.materialIds ?? [],
      question: turn?.data.question ?? (revise || onCard ? owner.data.question : ''),
      answer: turn?.data.response ?? (revise || onCard ? owner.data.response : ''),
    };
    // Preserve the chosen topic, but never silently re-send an attachment.
    if (preview && !value.materialIds.length) {
      if (!revise && !onCard) setDraft(value);
      return void generate(value);
    }
    if (turn || action === 'manual') value.stamp = snapshot(value, thread, source, owner, language).stamp;
    if (draft?.stamp) setPrior(draft);
    else if (existing?.stamp) setPrior(existing);
    setDraft(value);
    setAdjust(action === 'custom' || preview);
  }

  function adopt(value: Draft) {
    // Validate the live canvas again in the explicit apply handler.
    const project = useProjects.getState();
    if (project.activeId !== projectId || project.switching) return;
    const live = useStore.getState();
    const now = sideThreads(live.nodes, live.edges).find(item => item.id === thread.id);
    const target = live.nodes.find(n => n.id === now?.owner);
    const origin = now && discussionSource(now, live.nodes);
    if (!now || !target || !origin || !value.question.trim() || !value.answer.trim()) return;
    const latest = snapshot(value, now, origin, target, useI18n.getState().lang);
    if (latest.stamp !== value.stamp) return;
    const create = !onCard && !value.revise;
    const view = useSideView.getState().view;
    const viewport = flow.getViewport();
    const selection = live.selectedNodeIds;
    const id = saveSideDiscussion(thread.id, {
      reviseCurrent: value.revise, question: value.revise ? target.data.question : value.question.trim(),
      answer: value.answer.trim(), model: value.result?.status === 'draft' ? value.result.model : undefined,
      scope: { focus: value.focus, focusNodeId: value.focusNodeId, materialIds: value.materialIds, reviewedTurns: latest.versions },
    });
    if (!id) return;
    useUiStore.getState().setDraft(value.revise ? reviseKey : key, '');
    setDraft(undefined);
    setPrior(undefined);
    setAdjust(false);
    if (create) {
      closeSide();
      requestAnimationFrame(() => {
        if (useProjects.getState().activeId !== projectId || useStore.getState().selectedNodeId !== id) return;
        // Keep the new node selected, without opening a separate formatting task.
        const tool = useCanvasToolCards.getState().active;
        if (tool?.name === 'selection-properties') tool.suspend();
        void flow.fitView({ nodes: [{ id }], maxZoom: 1, padding: .25, duration: motionDuration(160) });
      });
    }
    const { history, historyIndex } = useStore.getState();
    const savedStep = history[historyIndex];
    if (feedback.current) useUiStore.getState().dismissToast(feedback.current);
    feedback.current = toast('success', t(create ? 'discussion.branched' : 'discussion.updated'), 6500, {
      label: t('canvas.undo'), run: () => {
        const state = useStore.getState();
        const project = useProjects.getState();
        if (project.activeId !== projectId || project.switching || state.historyIndex !== historyIndex
          || !sameGraph(savedStep, state.history[historyIndex]) || !sameGraph(savedStep, state)) {
          toast('info', t('discussion.undoConflict'));
          return;
        }
        state.undo();
        if (useStore.getState().historyIndex !== historyIndex - 1 || !view?.current || view.mode === 'rail') return;
        if (create) {
          useStore.getState().setSelectedNodeIds(selection);
          void flow.setViewport(viewport);
        }
        showSide(view.owner, view.current, view.mode, false, view.child);
      },
    });
  }

  if (!draft || !current) return <div ref={controls} className="contents" data-side-chat-controls="" data-type-surface="conversation">
    {children({ begin, canRevise, completed: turns.length > 0, saved: !!saved, savedRevision: !!savedRevision, busy: !!busy || working, pending, stop })}
  </div>;
  const { input, stamp } = current;
  const stale = !!draft.stamp && draft.stamp !== stamp;
  const result = draft.result;
  const invalid = input.task.focusTurnId === '' || input.materials.some(m => !m.text);
  const unchanged = updating && original.trim() === draft.answer.trim()
    && (draft.revise || owner.data.question.trim() === draft.question.trim());
  const ready = !working && !busy && !stale && !invalid && !unchanged && !comparing
    && !!draft.question.trim() && !!draft.answer.trim() && (!draft.revise || canRevise);
  const update = (patch: Partial<Draft>) => { setError(''); setDraft({ ...draft, ...patch }); };
  const title = comparing ? t(draft.revise ? 'discussion.original' : 'discussion.originalPair')
    : t(draft.revise ? 'discussion.revise' : onCard ? 'discussion.pairPreview' : 'discussion.independent');
  const count = fmt(t('discussion.turns'), { n: turns.length });
  const editor = <section ref={panel} data-side-discussion-editor="" data-type-surface="conversation" aria-label={title}
    className="discussion-editor text-control" onKeyDown={handleCanvasPanelKeyDown}>
    <div className={branching ? 'side-chat-head card-heading branch-heading' : 'side-chat-head'}>
      {branching && !(adjust && draft.stamp) ? <SideBranchIcon {...sideChatIconProps} size={16} />
        : <button type="button" data-discussion-back={branching ? undefined : ''}
          aria-label={t(branching ? 'discussion.showDraft' : 'discussion.back')} data-tooltip={t(branching ? 'discussion.showDraft' : 'discussion.back')}
          onClick={() => back()}><ArrowLeft size={16} aria-hidden /></button>}
      <strong className="text-ink font-medium truncate" data-tooltip={title} data-tooltip-overflow>{title}</strong>
      {adjust || working || comparing
        ? <span className="ml-auto shrink-0 text-ink-muted">{count}</span>
        : <button type="button" className="ml-auto" data-button="primary" data-discussion-accept="" disabled={!ready}
          onClick={() => ready && adopt(draft)}>{t(updating ? 'discussion.accept' : 'discussion.acceptCreate')}</button>}
      {branching && <StudioTools full={full} toggle={() => setFull(!full)} close={() => leave(working && !draft.stamp && !adjust)} branch />}
    </div>
    {working ? <div className="discussion-progress text-ink-muted" role="status">
      <Loader2 className="animate-spin" size={16} aria-hidden />{t('discussion.generating')}
      <button type="button" data-button="quiet" data-discussion-stop="" onClick={() => {
        if (branching && !draft.stamp && !adjust) leave(true);
        else { stop(); setAdjust(!draft.stamp); }
      }}>{t('actions.stop')}</button>
    </div> : <>
      <div className="discussion-content nowheel" ref={content} key={adjust ? 'settings' : 'draft'}>
        {adjust ? <div className="discussion-settings" data-discussion-settings="">
          {!!scope?.materialIds?.length && !draft.stamp && <p>{t('discussion.confirmFiles')}</p>}
          <textarea rows={2} data-editor="body" data-discussion-focus="" placeholder={t('discussion.focus')}
            aria-label={t('discussion.focus')} value={draft.focus} onChange={e => update({ focus: e.target.value })} />
          <label>{t('discussion.focusTurn')}
            <select data-editor="field" value={draft.focusNodeId ?? ''} onChange={e => update({ focusNodeId: e.target.value || undefined })}>
              <option value="">{t('discussion.auto')}</option>
              {turns.map(({ node }, i) => <option key={node.id} value={node.id}>{i + 1} · {node.data.question.slice(0, 60)}</option>)}
            </select>
          </label>
          {!!models.length && <label>{t('discussion.model')}
            <select data-editor="field" value={selected ?? ''} onChange={e => setPreferred(e.target.value)}>
              {models.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>}
          {!!files.length && <fieldset>
            <legend>{t('discussion.materials')}</legend>
            {files.map(file => <label key={file.id} className="flex items-center gap-2">
              <input type="checkbox" checked={draft.materialIds.includes(file.id)} onChange={e => update({ materialIds: e.target.checked
                ? [...draft.materialIds, file.id] : draft.materialIds.filter(id => id !== file.id) })} />{file.name}
            </label>)}
          </fieldset>}
          {invalid && <button type="button" data-button="quiet" onClick={() => update({ materialIds: [], focusNodeId: undefined })}>
            {t('discussion.reset')}</button>}
          <details><summary>{t('discussion.request')}</summary>
            <pre>{sideDistillMessages(input)[0].content}{'\n\n'}{JSON.stringify(input, null, 2)}</pre>
          </details>
          {result?.status === 'needs_focus' && <section>
            <p>{t('discussion.needsFocus')}</p>
            {result.topics.map(topic => <button type="button" key={topic} data-button="quiet"
              onClick={() => update({ focus: topic, focusNodeId: undefined, result: undefined })}>{topic}</button>)}
          </section>}
          {result?.status === 'insufficient' && <p>{t('discussion.insufficient')}</p>}
          {result?.status !== 'draft' && result?.reviewNotes.map((note, i) => <p key={i}>{note}</p>)}
          {error && <p role="alert">{error}</p>}
        </div> : <>
          {stale && <div role="status" className="text-control text-ink-muted" data-discussion-stale="">
            <p>{t('discussion.changed')}</p>
            {!invalid && <button type="button" data-button="quiet" onClick={() => update({ stamp, result: undefined })}>{t('discussion.reviewed')}</button>}
          </div>}
          {unchanged && <p role="status" className="text-control text-ink-muted">{t('discussion.unchanged')}</p>}
          <textarea data-editor="prose" rows={1} data-discussion-question="" aria-label={t('discussion.question')}
            placeholder={t('discussion.question')} readOnly={draft.revise || comparing} value={draft.revise || comparing ? owner.data.question : draft.question}
            onChange={e => update({ question: e.target.value })} />
          <div className="discussion-divider" />
          <div className="discussion-answer">
            {changes && <div className="discussion-changes text-body" aria-hidden="true">
              {changes.map((part, index) => {
                if (!part.added && !part.removed) return part.value;
                const show = comparing ? part.removed : part.added;
                return <span key={index} data-discussion-change={comparing ? 'before' : 'after'}>{show ? part.value : ''}</span>;
              })}
            </div>}
            <textarea data-editor="prose" rows={3} data-discussion-answer="" aria-label={t('discussion.answer')}
              placeholder={t('discussion.answer')} readOnly={comparing} value={comparing ? original : draft.answer}
              onChange={e => update({ answer: e.target.value })} />
          </div>
          {!comparing && !stale && result?.status === 'draft' && !!result.sourceIds.length &&
            <details className="discussion-evidence text-control text-ink-muted">
              <summary>{t('discussion.sources')} · {result.sourceIds.filter(id => id.startsWith('T')).map(id => id.slice(1)).join('、')}</summary>
              {result.reviewNotes.map((note, index) => <p key={index}>{note}</p>)}
              {input.turns.filter(turn => result.sourceIds.includes(turn.id)).map(turn => <p key={turn.id}>
                <strong>{turn.id.slice(1)} · {turn.question}</strong><br />{turn.answer}</p>)}
            </details>}
        </>}
      </div>
      <footer className="flex items-center gap-1">
        {adjust ? <>
          <button type="button" data-button="quiet" onClick={() => { update({ stamp, result: undefined }); setAdjust(false); }}>
            {t('discussion.manual')}</button>
          <button type="button" className="ml-auto" data-button="primary" data-discussion-generate="" disabled={!!busy || invalid || !model || !turns.length}
            onClick={() => void generate(draft)}>{t('discussion.generate')}</button>
        </> : <>
          <button type="button" data-button="quiet" data-discussion-adjust="" disabled={comparing}
            aria-label={t('discussion.adjust')} data-tooltip={t('discussion.adjust')} onClick={() => setAdjust(true)}>
            <SlidersHorizontal size={14} aria-hidden /><span>{t('discussion.adjust')}</span></button>
          <button type="button" data-button="quiet" data-icon-only data-discussion-generate="" disabled={comparing || !!busy || invalid || !model || !turns.length}
            aria-label={t('common.regenerate')} data-tooltip={t('common.regenerate')} onClick={() => void generate(draft)}>
            <RefreshCw size={14} aria-hidden /></button>
          {prior && <button type="button" data-button="quiet" data-icon-only disabled={comparing} aria-label={t('discussion.prior')} data-tooltip={t('discussion.prior')}
            onClick={() => { setDraft(prior); setPrior(undefined); }}><Undo2 size={14} aria-hidden /></button>}
          {updating && <button type="button" className="ml-auto" data-button="quiet" data-discussion-compare=""
            aria-pressed={comparing} onClick={() => setComparing(!comparing)}>
            {t(comparing ? 'discussion.showDraft' : draft.revise ? 'discussion.compare' : 'discussion.comparePair')}</button>}
        </>}
      </footer>
    </>}
  </section>;
  if (!branching) return editor;
  return <SideStudio kind="branch" box={studio} id={thread.id} full={full} label={title} chat={<>
    <header className="card-heading card-chat-heading branch-chat-heading">
      <MessagesSquare size={16} aria-hidden />{t('cards.sideChat')}
      <span className="card-turn-count">{count}</span>
      <SideChatStop thread={thread} />
    </header>
    <SideChatBody thread={thread} near={false} onUse={id => begin('turn', id)} />
  </>}>{editor}</SideStudio>;
}
