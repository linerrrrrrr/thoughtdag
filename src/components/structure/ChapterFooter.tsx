import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Check, ChevronUp, Copy, MousePointer2, Redo2, TextSelect, Undo2, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { cutParents, type ChapterCut, type ChapterTree } from '../../lib/structure/allocation';
import { boundary } from '../../lib/structure/surface';
import type { StructureSession } from '../../lib/structure/use-structure';
import { toast } from '../../lib/ui-store';
import { ConfirmPanel, ParentOptions } from '../StructurePanels';
import { rangeLabel } from './scene';
import type { Reading } from './use-reading';
import { ChapterReadingTools } from './ReadingPane';

interface Props {
  session: StructureSession; tree: ChapterTree; preview: ChapterTree; reading: Reading;
  armed: boolean; busy: boolean; dockZoom: boolean;
  cancel: () => void; apply: () => void; accept: () => void; onGap: () => void; onReview: () => void;
}

function SelectedText({ tree, cut, reading }: Pick<Props, 'tree' | 'reading'> & { cut: ChapterCut }) {
  const t = useT(), { view, seek, height } = reading;
  const [open, expand] = useState(false), [copied, mark] = useState(false);
  const button = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const quote = tree.index.body.slice(cut.start, cut.end);
  useDismissableLayer({ open, refs: [button, box], priority: 5, restoreFocusRef: button, onDismiss: () => expand(false) });
  async function copy() {
    try { await navigator.clipboard.writeText(quote); mark(true); }
    catch { box.current?.querySelector('textarea')?.select(); toast('error', t('structure.copyFailed')); }
  }
  return <div className="st-quote-anchor">
    <button type="button" ref={button} className="st-btn st-quote-trigger" aria-expanded={open} data-preview-text
      aria-label={t('structure.rangeText')} onClick={() => { mark(false); expand(!open); }}>
      <TextSelect size={16} /><span>{rangeLabel(view, cut, t)}<small>{fmt(t('structure.chars'), { n: quote.length })}</small></span><ChevronUp size={14} />
    </button>
    {open && <div ref={box} className="st-quote" role="group" aria-label={t('structure.rangeText')}>
      <header><strong>{t('structure.rangeText')}</strong>
        <button type="button" className="st-btn" onClick={() => void copy()}>{copied ? <Check size={15} /> : <Copy size={15} />}
          {t(copied ? 'structure.copied' : 'structure.copy')}</button>
        <button type="button" className="st-icon" aria-label={t('common.close')} onClick={() => expand(false)}><X size={16} /></button>
      </header>
      <textarea data-editor="body" readOnly aria-label={t('structure.rangeText')} value={quote} />
      {reading.paper && <small>{t('structure.originalHint')}</small>}
      <div className="st-quote-actions">
        <button type="button" className="st-btn" onClick={() => { seek(boundary(view, cut.start).y - height * .22); expand(false); }}>
          <ArrowUpToLine size={15} />{t('structure.goStart')}</button>
        <button type="button" className="st-btn" onClick={() => { seek(boundary(view, cut.end).y - height * .76); expand(false); }}>
          <ArrowDownToLine size={15} />{t('structure.goEnd')}</button>
      </div>
    </div>}
  </div>;
}

export default function ChapterFooter({ tree, preview, session: s, reading, armed, busy, dockZoom, cancel, accept, apply, onGap, onReview }: Props) {
  const t = useT();
  const [prompt, ask] = useState<'discard' | 'replace'>();
  const { cut } = s.draft;
  const parents = cut ? cutParents(tree, cut, cut.replace ? cut.id : '').reverse() : [];
  const replaced = cut ? [...tree.nodes.values()].filter(row => !preview.nodes.has(row.id)) : [];
  const disabled = busy || !cut?.title.trim() || !preview.nodes.has(cut.id) || preview === tree;
  const pending = tree.index.sections.filter(n => n.disabled);
  function create() { if (!disabled) { if (replaced.length) ask('replace'); else accept(); } }
  return <>
    <footer className="st-foot" data-mode={cut ? 'cut' : armed ? 'armed' : 'read'}>
      {cut ? <>
        <SelectedText {...{ tree, reading, cut }} />
        {cut.replace ? <b className="st-adjust-name">{cut.title}</b> :
          <div className="st-cut-fields">
            <label><span>{t('structure.titleField')}</span>
              <input data-editor="field" data-cut-name type="text" aria-label={t('structure.titleField')} placeholder={t('structure.newTitle')} value={cut.title} maxLength={200}
                onChange={e => s.update({ cut: { ...cut, title: e.target.value, typed: true } })} onFocus={e => e.currentTarget.select()}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); create(); }
                }} />
            </label>
            <label><span>{t('structure.parent')}</span>
              <select data-editor="field" aria-label={t('structure.parent')} data-cut-parent value={cut.parentId} onChange={e => s.update({ cut: { ...cut, parentId: e.target.value, chosenParent: true } })}>
                <ParentOptions tree={tree} ids={parents} />
              </select>
            </label>
          </div>}
        {!!replaced.length && <small className="st-replacing" data-tooltip={replaced.map(n => n.title).join(' · ')}>
          {fmt(t('structure.overwrite'), { n: replaced.length })}</small>}
        <div data-action-group="tool" className="st-end">
          <button type="button" className="st-btn" onClick={cancel}>{t('common.cancel')}</button>
          <button type="button" data-button="primary" disabled={disabled} onClick={create} data-create-chapter>
            <Check size={15} />{t(cut.replace ? 'structure.useRange' : 'structure.newChapter')}</button>
        </div>
      </> : armed ? <>
        <span className="st-instruction"><MousePointer2 size={16} />{t('structure.rangeHint')}</span>
        <button type="button" className="st-btn" onClick={cancel}>{t('common.cancel')}</button>
      </> : <>
        <div className="st-count">
          <span>{fmt(t('structure.count'), { n: tree.nodes.size - pending.length })}</span>
          {!!pending.length && <button type="button" className="st-btn st-attention" data-structure-review onClick={onReview}>
            {fmt(t('structure.countReview'), { n: pending.length })}</button>}
          <i className="st-divider" />
          {tree.gaps.length ? <button type="button" data-structure-gap className="st-btn st-attention" onClick={onGap} disabled={busy}>
            {t('structure.gap')}</button> : <span className="st-all"><Check size={15} />{t('structure.covered')}</span>}
        </div>
        {dockZoom && <div className="st-footer-zoom">
          <span>{t('structure.source')}</span><ChapterReadingTools reading={reading} />
        </div>}
        <div data-action-group="tool" className="st-end">
          {(s.canUndo || s.canRedo) && <>
            <button type="button" className="st-icon" data-structure-undo disabled={busy || !s.canUndo} onClick={() => s.travel(true)}
              aria-label={t('structure.previousVersion')} data-tooltip={t('structure.previousVersion')}><Undo2 size={16} /></button>
            <button type="button" className="st-icon" data-structure-redo disabled={busy || !s.canRedo} onClick={() => s.travel(false)}
              aria-label={t('structure.nextVersion')} data-tooltip={t('structure.nextVersion')}><Redo2 size={16} /></button>
          </>}
          {(s.draft.dirty || s.conflict) && <button type="button" className="st-btn" data-structure-discard disabled={!!s.pending}
            onClick={() => ask('discard')}>{t('structure.discard')}</button>}
          <button type="button" data-button="primary" data-structure-apply disabled={!s.canApply} onClick={apply}>
            {t('structure.apply')}</button>
        </div>
      </>}
    </footer>
    {prompt === 'discard' && <ConfirmPanel title={t('structure.clearDraft')} action={t('structure.discard')} close={() => ask(undefined)}
      confirm={() => { ask(undefined); s.discard(); }} />}
    {prompt === 'replace' && <ConfirmPanel title={t('structure.replaceConfirm')} action={t(cut?.replace ? 'structure.useRange' : 'structure.replaced')}
      close={() => ask(undefined)} confirm={() => { ask(undefined); accept(); }}>
      <blockquote>{replaced.map(n => n.title).join('\n')}</blockquote>
    </ConfirmPanel>}
  </>;
}
