import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Sparkles, Trash2, X } from 'lucide-react';
import { fmt, t as translate, useT } from '../i18n';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { focusComposerBackground } from '../lib/editor-focus';
import { assignPassage, editChapter, lineage, removeChapter, type Chapter, type ChapterTree } from '../lib/structure/allocation';
import { structureProblem, type Passage, type Structure } from '../lib/structure/model';
import type { StructureSession } from '../lib/structure/use-structure';
import { rangeLabel } from './structure/scene';
import type { ReadingSurface } from '../lib/structure/surface';
import { toast } from '../lib/ui-store';
import { describeModel, useModels } from '../lib/use-models';
import { recognitionLabel, rememberRecognitionModel } from '../lib/structure/recognition-model';
import { RecognitionPickers } from './structure/RecognitionPickers';
import { useRecognitionChoice } from '../lib/structure/use-recognition-choice';

interface PanelProps { session: StructureSession; close: () => void }
interface EditorProps extends PanelProps { view: ReadingSurface; tree: ChapterTree; row: Chapter; accept: (id: string) => void }

export function Panel({ title, close, children, alert = false }: { title: string; close: () => void; children: ReactNode; alert?: boolean }) {
  const t = useT(), panel = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: true, modal: true, refs: [panel], priority: 8, onDismiss: close });
  useLayoutEffect(() => {
    const field = panel.current?.querySelector<HTMLElement>('[data-initial-focus]');
    field?.focus({ preventScroll: true });
    if (field instanceof HTMLInputElement) field.select();
  }, [title]);
  return <div data-scrim="surface" data-scrim-light="faint" className="st-shield">
    <div className="st-panel" data-dialog-layout="flow" tabIndex={-1} ref={panel} role={alert ? 'alertdialog' : 'dialog'} aria-label={title} aria-modal="true">
      <header><h3>{title}</h3><button type="button" className="st-icon" onClick={close} aria-label={t('common.close')}><X size={17} /></button></header>
      {children}
    </div>
  </div>;
}

export function RecognitionPanel({ session: s, scope, close, preset }: PanelProps & { scope?: Chapter; preset?: { instructions: string; chapter: boolean } }) {
  const t = useT();
  const choice = useRecognitionChoice(scope, preset?.chapter);
  const { ready, range, model, hint } = choice;
  const [suggestion, setSuggestion] = useState(preset?.instructions);
  function recognize() {
    if (!ready) return;
    rememberRecognitionModel(range, model);
    close();
    void s.load({ model, instructions: suggestion, scope: range === 'chapter' ? scope : undefined });
  }
  const question = t(range === 'chapter' ? 'structure.aiPart' : 'structure.instructions');
  const example = t(range === 'chapter' ? 'structure.chapterHint' : 'structure.instructionHint');
  return <Panel title={t('structure.aiTitle')} close={close}>
    <div className="question-composer st-compose" data-editor-frame="composer" data-cursor="text" onMouseDown={focusComposerBackground}>
      <textarea className="question-composer-input" data-editor="embedded" data-initial-focus data-structure-instructions
        rows={3} aria-label={question} placeholder={question + '\n' + example}
        value={suggestion ?? s.draft.instructions} onChange={e => suggestion === undefined
          ? s.update({ instructions: e.target.value }) : setSuggestion(e.target.value)} />
      <div className="question-composer-bar" data-cursor="native">
        <RecognitionPickers choice={choice} />
        <button type="button" data-structure-recognize data-button="primary" disabled={!ready} onClick={recognize}>
          <Sparkles size={16} aria-hidden />{t('structure.aiPreview')}</button>
      </div>
    </div>
    <small id="st-model-hint" className="editor-hint" role="status">{t(hint)}</small>
  </Panel>;
}

export function ProposalPanel({ session: s, view, accept }: { session: StructureSession; view: ReadingSurface; accept: () => void }) {
  const t = useT(), offer = s.offer;
  const catalog = useModels(offer?.job === 'ai');
  if (!offer) return null;
  const { job, changes, additions } = offer;
  const added = fmt(t('structure.suggested'), { n: additions });
  const revised = fmt(t('structure.revise'), { n: changes.length - additions });
  const close = () => s.settle(false);
  return <Panel title={t(job === 'ai' ? 'structure.previewTitle' : 'structure.read')} close={close}>
    <div className="st-suggestions">
      <p>{job === 'read' ? fmt(t('structure.restoreSummary'), { n: additions }) :
        [additions > 0 && added, changes.length > additions && revised].filter(Boolean).join(' · ')}</p>
      {offer.models.length > 0 && <div data-structure-answered>{fmt(t('structure.answeredBy'), {
        models: offer.models.map(id => {
          const item = catalog?.models.find(entry => entry.id === id);
          return item ? recognitionLabel(item) : describeModel(id);
        }).join(' / '),
      })}</div>}
      <ol>{changes.map(row => <li key={row.id}>
        <span>{row.rulerLabel && <b>{row.rulerLabel} </b>}{row.title}</span>
        <small>{row.disabled ? t('structure.check') : rangeLabel(view, { start: row.start, end: row.start + 1 }, t)}</small>
      </li>)}</ol>
    </div>
    <footer data-action-group="form">
      <button type="button" data-button="quiet" data-initial-focus onClick={close}>{t('common.cancel')}</button>
      <button type="button" data-button="primary" data-add-proposal disabled={s.conflict || s.stale}
        onClick={accept}>{t(job === 'ai' ? 'structure.addDraft' : 'structure.restoreHeadings')}</button>
    </footer>
  </Panel>;
}

export function ParentOptions({ tree, ids }: { tree: ChapterTree; ids: string[] }) {
  const t = useT();
  return <>
    <option value="">{t('structure.standalone')}</option>
    {ids.map(id => {
      const row = tree.nodes.get(id)!;
      return <option key={id} value={id}>{'　'.repeat(Math.min(5, row.depth - 1)) + row.title}</option>;
    })}
  </>;
}

function commitValid(s: StructureSession, result: Structure, id: string, close: () => void) {
  const issue = structureProblem(result);
  if (issue) { toast('error', translate(issue)); return; }
  s.commit(result, id);
  close();
}

export function ChapterEditor({ tree, row, session: s, accept, close, view }: EditorProps) {
  const t = useT();
  const [remove, confirm] = useState(false), [gap, leave] = useState(false);
  const draft = s.draft.editing?.id === row.id ? s.draft.editing : { id: row.id, title: row.title, parentId: row.parentId };
  const parents = [...tree.nodes.values()].filter(n => !n.disabled && n.depth < 9 && !lineage(tree, n.id).includes(row.id));
  function cancel() { s.update({ editing: undefined }); close(); }
  if (remove) return <Panel key="remove" title={t('structure.remove')} close={() => confirm(false)} alert>
    <div className="st-removal"><b>{row.title}</b><p>{t('structure.removeHint')}</p></div>
    {!row.disabled && <label className="st-check"><input type="checkbox" checked={gap} onChange={e => leave(e.target.checked)} />
      {t('structure.leaveGap')}</label>}
    <footer data-action-group="form">
      <button type="button" data-button="quiet" onClick={() => confirm(false)}>{t('common.cancel')}</button>
      <button type="button" data-button="danger" data-initial-focus data-confirm-remove
        onClick={() => commitValid(s, removeChapter(tree, row.id, gap), '', close)}>{t('structure.confirmRemove')}</button>
    </footer>
  </Panel>;
  return <Panel title={t('structure.edit')} close={close}>
    <label className="st-field">
      <span>{t('structure.titleField')}</span>
      <input data-editor="field" type="text" value={draft.title} data-structure-name data-initial-focus maxLength={200}
        onChange={e => s.update({ editing: { ...draft, title: e.target.value } })} />
    </label>
    {!row.disabled && <label className="st-field">
      <span>{t('structure.parent')}</span>
      <select data-editor="field" value={draft.parentId} data-structure-parent onChange={e => s.update({ editing: { ...draft, parentId: e.target.value } })}>
        <ParentOptions tree={tree} ids={parents.map(n => n.id)} />
      </select>
    </label>}
    <small className="st-chapter-info">{rangeLabel(view, row, t)}{row.children.length > 0 && ' · ' +
      fmt(t('structure.children'), { n: row.children.length })}</small>
    <footer data-action-group="form">
      <button type="button" data-button="quiet" className="st-remove" data-structure-remove onClick={() => confirm(true)}><Trash2 size={15} />{t('structure.remove')}</button>
      <div data-action-pair>
        <button type="button" data-button="quiet" onClick={cancel}>{t('common.cancel')}</button>
        <button type="button" data-button="primary" data-structure-save disabled={!draft.title.trim()} onClick={() => {
          if (row.disabled) { accept(row.id); close(); return; }
          commitValid(s, editChapter(tree, row.id, draft.title, draft.parentId), row.id, close);
        }}>{t(row.disabled ? 'structure.accept' : 'common.save')}</button>
      </div>
    </footer>
  </Panel>;
}

export function GapEditor({ tree, gap, session: s, close, create }: PanelProps & {
  tree: ChapterTree; gap: Passage; create: () => void;
}) {
  const t = useT(), [id, select] = useState('');
  return <Panel title={t('structure.gapTitle')} close={close}>
    <blockquote>{tree.index.body.slice(gap.start, gap.end)}</blockquote>
    <label className="st-field">
      <span>{t('structure.assignTo')}</span>
      <select data-editor="field" data-initial-focus value={id} onChange={e => select(e.target.value)}>
        <option value="">{t('structure.newChapter')}</option>
        {[...tree.nodes.values()].filter(n => !n.disabled).map(n => <option key={n.id} value={n.id}>{n.title}</option>)}
      </select>
    </label>
    <footer data-action-group="form">
      <button type="button" data-button="quiet" onClick={close}>{t('common.cancel')}</button>
      <button type="button" data-button="primary" onClick={() => {
        if (id) commitValid(s, assignPassage(tree, gap, id), id, close);
        else { create(); close(); }
      }}><Check size={15} />{t(id ? 'structure.assign' : 'structure.newChapter')}</button>
    </footer>
  </Panel>;
}

export function ConfirmPanel({ title, action, close, confirm, children }: {
  title: string; action: string; close: () => void; confirm: () => void; children?: ReactNode;
}) {
  const t = useT();
  return <Panel title={title} close={close} alert>
    {children}
    <footer data-action-group="form">
      <button type="button" data-button="quiet" onClick={close} data-initial-focus>{t('common.cancel')}</button>
      <button type="button" data-button="primary" data-confirm-action onClick={confirm}>{action}</button>
    </footer>
  </Panel>;
}
