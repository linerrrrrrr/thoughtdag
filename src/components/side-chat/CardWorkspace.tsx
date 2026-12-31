import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, FileText, MessagesSquare, PanelLeftOpen,
  Plus, Presentation, SquarePen, Trash2, Undo2 } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { SideCardIcon, sideChatIconProps } from '../../lib/ui-icons';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { Attachment } from '../../types';
import { createSide, isSideDraft, type SideThread } from '../../lib/side-chat';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { toast } from '../../lib/ui-store';
import { isViewerMode } from '../../lib/viewer-mode';
import { isImeComposing } from '../../utils';
import { canKeepNewCard, canRequestOfficeClose, getOfficeSession, officeDocumentBoundaryRef, officeDocumentSnapshot, saveOfficeSession,
  subscribeOfficeDocuments } from '../../lib/office-document-session';
import { cardDraft, cardFileName, cardTitle, newCards, renameCard, useCardDrafts } from '../../lib/side-cards/drafts';
import OfficeDocumentEditor from '../OfficeDocumentEditor';
import OfficeDocumentPreview from '../OfficeDocumentPreview';
import { minimizeSide, useSideView, type SideView } from './side-chat-view';
import { canUndoCard, insertAnswer, leaveStudio, makeCard, openCardRail, removeCard, showCard, undoCard } from './card-actions';
import { SideChatFrame } from './SideChatFrame';
import { SideStudio, StudioTools } from './SideStudio';
import { useRevealSide } from './use-side-viewport';
import SideChatBody from './SideChatBody';
import { SideChatStop } from './SideChatQueue';

interface Props {
  host?: HTMLElement;
  view: SideView;
  saved?: number;
  threads: SideThread[];
  current?: SideThread;
  card?: Attachment;
}

function CardPanel({ view, host, saved, file, projectId }: Props & { host: HTMLElement; file: Attachment; projectId: string }) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  const open = () => showCard(view, file.id);
  useRevealSide(panel, host, view);
  useDismissableLayer({ open: true, refs: [panel], priority: -.5, dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => minimizeSide(view.owner) });
  return <SideChatFrame {...{ host, saved, panel }} owner={view.owner} label={t('cards.preview')}>
    <div className="side-chat-head" data-type-surface="conversation" data-card-heading="">
      <SideCardIcon {...sideChatIconProps} />
      <strong data-tooltip={file.name}>{cardTitle(file.name)}</strong>
      {!isViewerMode && <button type="button" data-card-edit="" aria-label={t('cards.open')} data-tooltip={t('cards.open')}
        onClick={open}><SquarePen size={15} aria-hidden /></button>}
    </div>
    <div className="card-preview" data-card-preview={file.id} data-type-surface="native-document">
      <OfficeDocumentPreview projectId={projectId} nodeId={view.owner} attachment={file} canMark={false}
        onOpen={isViewerMode ? undefined : open} />
    </div>
  </SideChatFrame>;
}

function ChatHeading({ view, current, threads }: { view: SideView; current: SideThread; threads: SideThread[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const switcher = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [switcher], onDismiss: () => setOpen(false) });
  const choose = (thread: string | null) => {
    setOpen(false);
    if (thread && view.studio && thread !== current.id) showCard(view, view.studio, thread);
  };
  const count = current.turns.filter(turn => !isSideDraft(turn.node)).length;
  return <header className="card-heading card-chat-heading">
    <div ref={switcher} className="card-picker">
      <button type="button" data-button="quiet" aria-expanded={open} aria-label={t('cards.select')} data-card-chat=""
        onClick={() => setOpen(!open)}>
        <MessagesSquare size={16} aria-hidden />{t('cards.sideChat')}<ChevronDown size={13} aria-hidden />
      </button>
      {open && <div role="group" aria-label={t('cards.select')} className="card-menu nowheel" data-selection-menu="">
        {threads.map(thread => <button type="button" key={thread.id} aria-pressed={thread.id === current.id} onClick={() => choose(thread.id)}>
          <MessagesSquare size={15} aria-hidden /><span>{thread.turns[0].node.data.question || thread.mark?.text || t('cards.newChat')}</span>
          {thread.id === current.id && <Check size={14} aria-hidden />}
        </button>)}
      </div>}
    </div>
    <span className="card-turn-count">{fmt(t('cards.turns'), { count })}</span>
    <SideChatStop thread={current} />
    <button type="button" data-button="quiet" data-icon-only data-card-new-chat="" aria-label={t('cards.newChat')}
      data-tooltip={t('cards.newChat')} onClick={() => choose(createSide(view.owner))}><Plus size={16} aria-hidden /></button>
  </header>;
}

interface EditorProps {
  view: SideView;
  projectId: string;
  file: Attachment;
  files: Attachment[];
  current: SideThread;
  threads: SideThread[];
  saved: boolean;
}

function FilePicker({ view, current, projectId, file, files, saved }: EditorProps) {
  const t = useT();
  const session = getOfficeSession(projectId, view.owner, file, false, true);
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [picker], onDismiss: () => setOpen(false) });
  const Icon = /\.docx$/i.test(file.name) ? FileText : Presentation;
  return <div className="card-picker" ref={picker}>
    <button type="button" data-button="quiet" data-card-picker="" aria-expanded={open} aria-label={t('cards.choose')}
      data-tooltip={t('cards.choose')} onClick={() => setOpen(!open)}><Icon size={19} aria-hidden /><ChevronDown size={13} aria-hidden /></button>
    {open && <div className="card-menu nowheel" data-selection-menu="" role="group" aria-label={t('cards.format')}>
      <button type="button" data-card-create="pptx" onClick={() => { setOpen(false); void makeCard(view, current.id, 'pptx'); }}>
        <Presentation size={16} aria-hidden />{t('cards.newPptx')}</button>
      <button type="button" data-card-create="docx" onClick={() => { setOpen(false); void makeCard(view, current.id, 'docx'); }}>
        <FileText size={16} aria-hidden />{t('cards.newDocx')}</button>
      {saved && <button type="button" data-card-rail="" onClick={() => openCardRail(view.owner, file.id)}>
        <PanelLeftOpen size={16} aria-hidden />{t('cards.rail')}</button>}
      <hr />
      {files.map(item => {
        const draft = cardDraft({ projectId, nodeId: view.owner, id: item.id });
        const FileIcon = /\.docx$/i.test(item.name) ? FileText : Presentation;
        return <button type="button" data-pick-card={item.id} key={item.id} aria-pressed={item.id === file.id}
          onClick={() => { setOpen(false); if (file.id !== item.id) showCard(view, item.id); }}>
          <FileIcon size={16} aria-hidden /><span>{draft?.title || item.name}</span>
          {draft && <small>{t('cards.draft')}</small>}
          {file.id === item.id && <Check size={14} aria-hidden />}
        </button>;
      })}
      <hr />
      <button type="button" data-card-remove="" className="text-danger" disabled={!canRequestOfficeClose(session)}
        onClick={() => { setOpen(false); void removeCard(view, session); }}>
        <Trash2 size={15} aria-hidden />{t(saved ? 'cards.delete' : 'cards.discard')}
      </button>
    </div>}
  </div>;
}

function CardStudio(props: EditorProps) {
  const { view, projectId, file, current, threads } = props;
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [full, setFull] = useState(false);
  const session = useMemo(() => getOfficeSession(projectId, view.owner, file, false, true), [projectId, view.owner, file]);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const target = session.card!;
  const draft = useCardDrafts(s => cardDraft(target, s));
  const original = cardTitle(file.name);
  const name = draft?.title ?? original;
  const format = /\.docx$/i.test(file.name) ? 'docx' : 'pptx';
  const label = cardFileName(name, format) || t('cards.blank');
  const dirty = !!draft || session.dirty || session.pendingInput || !!session.ackRevision;
  const saving = session.saving;
  const enabled = dirty && !saving && (session.status === 'ready' || canKeepNewCard(session)) && !session.conflict && !session.closing;
  const close = () => leaveStudio(view);
  const office = useMemo(() => ({ get current() { return officeDocumentBoundaryRef(box).current; } }), []);
  useDismissableLayer({ open: true, modal: true, refs: [box, office], onDismiss: close });
  useDismissableLayer({ open: editing, refs: [titleField, saveButton], restoreFocus: false, onDismiss: reason => {
    setEditing(false);
    if (reason === 'escape') {
      renameCard(target, current.id, undefined);
      titleField.current?.blur();
    }
  } });
  const save = async () => {
    if (!enabled) return;
    if (!cardFileName(name, format)) {
      toast('info', t('cards.needTitle'));
      titleField.current?.focus();
      return;
    }
    try {
      await saveOfficeSession(session, canKeepNewCard(session));
      setEditing(false);
    } catch {
      toast('error', t('cards.saveError'));
    }
  };
  const status = saving ? t('cards.saving') : dirty ? t('cards.unsaved') : t('cards.saved');
  return <SideStudio kind="card" box={box} id={file.id} full={full} label={label} chat={<>
    <ChatHeading {...{ view, current, threads }} />
    <SideChatBody key={current.id} thread={current} near={false} cardTitle={label}
      onUse={id => void insertAnswer(current.id, id)} />
  </>}>
    <header className="card-heading card-file-heading">
      <FilePicker {...props} />
      <label className="card-file-name" data-editor-frame="field" data-cursor="text" data-tooltip={label}>
        <input type="text" ref={titleField} data-editor="embedded" data-card-title="" aria-label={t('cards.name')}
          maxLength={120} placeholder={t('cards.blank')} value={name} onFocus={() => setEditing(true)}
          onChange={e => { setEditing(true); renameCard(target, current.id, e.target.value === original ? undefined : e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) { e.preventDefault(); void save(); } }} />
        <span>.{format}</span>
      </label>
      <span className="card-save-status" role="status">{status}</span>
      {canUndoCard(session) && <button type="button" data-card-undo="" data-button="quiet" data-icon-only
        aria-label={t('cards.undo')} data-tooltip={t('cards.undo')} onClick={() => void undoCard(view, session)}><Undo2 size={16} aria-hidden /></button>}
      <button type="button" ref={saveButton} data-card-save="" data-button="primary" disabled={!enabled}
        onClick={() => void save()}>{t('cards.save')}</button>
      <StudioTools full={full} toggle={() => setFull(!full)} close={close} />
    </header>
    <div data-document-fill="" className="card-document">
      <OfficeDocumentEditor sideCard nodeId={view.owner} attachment={file} editDocument />
    </div>
  </SideStudio>;
}

export default function CardWorkspace(props: Props) {
  const { view, current, card } = props;
  const projectId = useProjects(s => s.activeId) ?? 'default';
  const drafts = useCardDrafts();
  const saved = useStore(s => s.nodes.find(n => n.id === view.owner)?.data.sideCards);
  const files = [...(saved ?? []), ...newCards({ projectId, nodeId: view.owner }, drafts).filter(f => !saved?.some(s => s.id === f.id))];
  const file = files.find(item => item.id === view.studio);
  useLayoutEffect(() => {
    if (view.studio && (!file || !current || isViewerMode) && useSideView.getState().view === view) leaveStudio(view);
  }, [file, current, view]);
  if (card && props.host) return <CardPanel {...props} host={props.host} projectId={projectId} file={card} />;
  if (!current || !file || isViewerMode) return null;
  return <CardStudio key={file.id} {...{ view, file, files, current, projectId }} saved={!!saved?.includes(file)} threads={props.threads} />;
}
