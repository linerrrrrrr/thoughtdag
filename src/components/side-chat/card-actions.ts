import { fmt, t } from '../../i18n';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { createSide } from '../../lib/side-chat';
import { confirmDialog, toast, useUiStore } from '../../lib/ui-store';
import { isViewerMode } from '../../lib/viewer-mode';
import { blankOfficeBlob, officeFormat } from '../../lib/office-formats';
import { cardIsCurrent, findOfficeSession, readOfficeCard, reopenOfficeSession, requestOfficeClose,
  type OfficeDocumentSession } from '../../lib/office-document-session';
import { beginCard, cardDraft, newCards, resolveCard, type CardFormat, type CardKey, type CardOwner } from '../../lib/side-cards/drafts';
import { cardIntent } from '../../lib/side-cards/intent';
import type { CardTurn } from '../../lib/side-cards/turn';
import { sideList, useSideView, type SideView } from './side-chat-view';

function ownerFor(view: SideView): CardOwner {
  return { projectId: useProjects.getState().activeId ?? 'default', nodeId: view.owner };
}

function available(owner: CardOwner, view: SideView) {
  return useSideView.getState().view === view && !isViewerMode && !useProjects.getState().switching
    && owner.projectId === ownerFor(view).projectId && useUiStore.getState().condenseRun.status !== 'building'
    && useStore.getState().nodes.some(n => n.id === owner.nodeId && !n.data.archived);
}

export function showCard(view: SideView, id: string, thread?: string) {
  const owner = ownerFor(view);
  const target = { ...owner, id };
  const file = resolveCard(useStore.getState().nodes, target);
  if (!file || !available(owner, view)) return;
  const threads = sideList(view.owner);
  const preferred = thread ?? view.current ?? cardDraft(target)?.thread ?? file.cardThreadId;
  const current = threads.find(item => item.id === preferred)?.id ?? threads.at(-1)?.id ?? createSide(view.owner);
  if (!current) return;
  useSideView.setState(state => ({
    view: { owner: view.owner, mode: 'dock', current, studio: file.id, returnTo: view.returnTo ?? view },
    last: new Map(state.last).set(view.owner, current),
  }));
}

export function leaveStudio(view: SideView) {
  if (view !== useSideView.getState().view) return;
  const prior = view.returnTo;
  const restore = prior && (!prior.card || useStore.getState().nodes.find(n => n.id === view.owner)?.data.sideCards?.some(c => c.id === prior.card));
  useSideView.setState({ view: restore ? prior : { owner: view.owner, mode: 'dock', current: view.current } });
}

export function openCardRail(owner: string, card: string) {
  useSideView.setState({ view: { owner, card, mode: 'dock' } });
}

export function resumeCardEditor(target: CardKey) {
  const view: SideView = { owner: target.nodeId, mode: 'rail' };
  if (ownerFor(view).projectId !== target.projectId || useProjects.getState().switching || isViewerMode
    || !resolveCard(useStore.getState().nodes, target)) return false;
  const current = useSideView.getState().view;
  if (current?.owner === target.nodeId && current.studio === target.id) return true;
  useSideView.setState({ view });
  showCard(view, target.id);
  return useSideView.getState().view?.studio === target.id;
}

let opening: SideView | undefined;
export async function makeCard(view: SideView, thread: string, format?: CardFormat) {
  const owner = ownerFor(view);
  if (!available(owner, view) || opening === view) return;
  if (!format) {
    const saved = useStore.getState().nodes.find(n => n.id === owner.nodeId)?.data.sideCards ?? [];
    const existing = [...saved, ...newCards(owner)].reverse().find(file => file.cardThreadId === thread);
    if (existing) return showCard(view, existing.id, thread);
  }
  opening = view;
  try {
    const bytes = new Uint8Array(await (await blankOfficeBlob(format ?? 'pptx')).arrayBuffer());
    if (!available(owner, view)) return;
    const file = beginCard(owner, thread, format ?? 'pptx', t('cards.blank'), bytes);
    showCard(view, file.id, thread);
  } catch {
    toast('error', t('cards.openFailed'));
  } finally {
    if (opening === view) opening = undefined;
  }
}

export async function removeCard(view: SideView, session: OfficeDocumentSession) {
  const target = session.card;
  if (!target || !available(target, view) || target.id !== view.studio) return;
  const file = resolveCard(useStore.getState().nodes, target);
  if (!file) return;
  const draft = cardDraft(target);
  const fresh = !!draft?.file;
  const label = t(fresh ? 'cards.discard' : 'cards.delete');
  const current = () => available(target, view) && resolveCard(useStore.getState().nodes, target) === file;
  const closed = await requestOfficeClose(session, async () => {
    if (!current() || cardDraft(target) !== draft) return false;
    const ok = await confirmDialog({ title: label, confirmLabel: label, danger: true, initialFocus: fresh ? 'cancel' : 'confirm',
      message: fmt(t(fresh ? 'cards.discardConfirm' : 'cards.deleteConfirm'), { name: draft?.title || file.name }) });
    return ok && current() && draft === cardDraft(target);
  });
  if (!closed) return;
  if (!fresh && current()) {
    const state = useStore.getState();
    state.pushHistory();
    useStore.setState({ nodes: state.nodes.map(n => n.id !== target.nodeId ? n : {
      ...n, data: { ...n.data, sideCards: n.data.sideCards?.filter(item => item.id !== file.id) },
    }) });
    state.pushHistory();
  }
  leaveStudio(view);
}

export function canUndoCard(session: OfficeDocumentSession) {
  return !!session.cardUndo && session.dirty && cardIsCurrent(session, session.cardUndo);
}

export async function undoCard(view: SideView, session: OfficeDocumentSession) {
  const before = session.cardUndo;
  const current = () => available(session, view) && session.cardUndo === before;
  try {
    if (!before || !current() || !canUndoCard(session)) return;
    const basis = await readOfficeCard(session);
    if (!current() || !canUndoCard(session)) return;
    await reopenOfficeSession(session, { basis, current, content: before.content, page: before.page, undo: true });
  } catch {
    toast('info', t('cards.changed'));
  }
}

/** Bind a request to the exact visible thread and editor before starting asynchronous work. */
// Store only the identity at enqueue time. Read the latest editor content
// and check its permissions when the queued request reaches the front.
export function queuedCardId(thread: string, text: string) {
  const view = useSideView.getState().view;
  if (!view || (view.current !== thread && view.child !== thread)) return;
  if (cardIntent(text, !!view.studio)) return view.studio ?? null;
}

export function prepareQueuedCard(thread: string, text: string, cardId: string | null) {
  if (queuedCardId(thread, text) === cardId) return captureCardTurn(thread, text);
}

export function captureCardTurn(thread: string, text: string, insert = false): CardTurn | undefined {
  const view = useSideView.getState().view;
  if (!view || (view.current !== thread && view.child !== thread)) return;
  const intent = cardIntent(text, !!view.studio);
  if (!intent) return;
  const owner = ownerFor(view);
  const target = view.studio ? { ...owner, id: view.studio } : undefined;
  const file = target && resolveCard(useStore.getState().nodes, target);
  const draft = target && cardDraft(target);
  const editor = file ? findOfficeSession(owner.projectId, file) : undefined;
  const session = editor?.owner && editor.status === 'ready' ? editor : undefined;
  const readOnlyFile = file && !session && !insert && !intent.write && !editor?.dirty && !editor?.pendingInput
    && !editor?.conflict && !editor?.saving && !editor?.recovery ? file : undefined;
  if (view.studio && !readOnlyFile && (!session?.card || session.saving || session.conflict)) {
    throw new Error(t('cards.unavailable'));
  }
  const format = file ? officeFormat(file.name) : intent.format;
  if (!format || format === 'xlsx') throw new Error(t('cards.unavailable'));
  const generation = session?.generation, epoch = session?.epoch;
  const current = () => available(owner, view)
    && (!target || (resolveCard(useStore.getState().nodes, target) === file && cardDraft(target) === draft))
    && (!session || (session.generation === generation && session.epoch === epoch))
    && (!readOnlyFile || (!editor?.dirty && !editor?.pendingInput && !editor?.saving && !editor?.conflict));
  return {
    format, session, readOnlyFile, current, name: draft?.title ?? file?.name, write: insert || intent.write,
    open(title, bytes, text) {
      if (!current() || view.studio) throw new Error(t('cards.changed'));
      const draft = beginCard(owner, thread, format, title, bytes, text);
      showCard(view, draft.id, thread);
    },
  };
}

export async function insertAnswer(thread: string, id: string) {
  const text = useStore.getState().nodes.find(node => node.id === id)?.data.response;
  if (!text) return;
  try {
    const turn = captureCardTurn(thread, '', true);
    if (!turn) return;
    const { insertCardReply } = await import('../../lib/side-cards/turn');
    await insertCardReply(turn, text);
  } catch (error) {
    toast('info', error instanceof Error && error.message === t('cards.invalidLayout') ? error.message : t('cards.invalid'));
  }
}
