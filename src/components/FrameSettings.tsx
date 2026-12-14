import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Files, Frame, Maximize, MousePointer2, Trash2 } from 'lucide-react';
import type { ThoughtNode } from '../types';
import { useStore } from '../store';
import { FRAME_COLORS } from '../lib/constants';
import { frameMembers, selectableFrameContents } from '../lib/frames';
import { leaveRegionForObjectPick, useCanvasEditing } from '../lib/canvas-editing';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { confirmDialog } from '../lib/ui-store';
import { isImeComposing } from '../utils';
import { useT, fmt } from '../i18n';

const actionClass = 'w-full min-h-8 px-2.5 py-1.5 rounded-control text-control text-ink-muted hover:bg-wash transition-colors flex items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 when-unavailable';
const colorLabels = {
  gray: 'frame.colorGray', violet: 'frame.colorViolet', amber: 'frame.colorAmber',
  green: 'frame.colorGreen', sky: 'frame.colorSky', rose: 'frame.colorRose',
} as const;

function FrameName({ frame }: { frame: ThoughtNode }) {
  const t = useT();
  const editor = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(frame.data.question);
  const cancel = () => { setEditing(false); setDraft(frame.data.question); };
  const commit = () => {
    useStore.getState().setFrameProperties([frame.id], { title: draft });
    setEditing(false);
  };
  const dismiss = useInlineEditDismiss({ active: editing, ref: editor, onOutside: commit, onCancel: cancel });
  return <div ref={editor} onBlur={dismiss.onBlur} className="space-y-2">
    <label className="block space-y-1.5">
      <span className="text-control text-ink-muted">{t('frame.settingsName')}</span>
      <input data-editor="field" data-frame-name aria-label={t('frame.settingsName')} type="text" maxLength={120}
        value={editing ? draft : frame.data.question} placeholder={t('frame.titlePlaceholder')}
        onFocus={() => { setDraft(frame.data.question); setEditing(true); }}
        onChange={event => { setDraft(event.target.value); setEditing(true); }}
        onKeyDown={event => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); commit(); } }}
        className="h-9 w-full" />
    </label>
  </div>;
}

/** Expand the picked set explicitly, independent of linked movement and frame geometry. */
export function FrameSelectionActions({ frames, nodeIds }: { frames: ThoughtNode[]; nodeIds: string[] }) {
  const t = useT();
  const nodes = useStore(state => state.nodes);
  const ids = frames.map(frame => frame.id);
  const contents = selectableFrameContents(nodes, ids);
  const selected = new Set(nodeIds);
  const total = contents.nodeIds.length;
  const picked = contents.nodeIds.filter(id => selected.has(id)).length;
  const mixed = selected.size > 0;
  const choose = (includeFrames: boolean) => {
    leaveRegionForObjectPick(true);
    useCanvasEditing.getState().requestProperties();
    useStore.getState().selectFrameContents(ids, includeFrames, nodeIds);
  };
  return <section className="px-4 py-3 border-b border-line space-y-2" aria-label={t('frame.settingsRange')} data-frame-selection>
    <div className="flex items-baseline justify-between flex-wrap gap-1">
      <h3 className="text-title font-semibold">{t('frame.settingsRange')}</h3>
      <span className="text-control text-ink-muted tabular-nums" data-frame-content-count>
        {mixed ? fmt(t('frame.contentSelected'), { n: picked, nodes: total }) : fmt(t('frame.contentCount'), { nodes: total })}
      </span>
    </div>
    {contents.frameIds.length > 0 && <p className="text-control text-ink-muted">{fmt(t('frame.nestedCount'), { n: contents.frameIds.length })}</p>}
    <div className="-mx-2 space-y-0.5">
      <button type="button" className={actionClass} data-frame-select-all disabled={picked === total && !contents.frameIds.length}
        onClick={() => choose(true)}><Frame size={14} className="shrink-0" />{t(mixed ? 'frame.addContents' : 'frame.selectWithContents')}</button>
      <button type="button" className={actionClass} data-frame-select-contents disabled={!total}
        onClick={() => choose(false)}><MousePointer2 size={14} className="shrink-0" />{t(mixed ? 'frame.replaceWithNodes' : 'frame.selectContents')}</button>
    </div>
  </section>;
}

/** Frame-only fields share the inspector but never implicitly select contents. */
export default function FrameSettings({ frames, children }: { frames: ThoughtNode[]; children: ReactNode }) {
  const t = useT();
  const carryInput = useRef<HTMLInputElement>(null);
  const ids = frames.map(frame => frame.id);
  const carried = frames.filter(frame => frame.data.frameCarry !== false);
  const mixedCarry = carried.length > 0 && carried.length < frames.length;
  const allCarry = carried.length === frames.length;
  const colors = new Set(frames.map(frame => frame.data.frameColor ?? 'gray'));
  useEffect(() => { if (carryInput.current) carryInput.current.indeterminate = mixedCarry; }, [mixedCarry]);
  return <>
    <section className="px-4 py-3 space-y-3" aria-label={t('frame.settingsBasic')} data-frame-settings>
      {frames.length === 1 ? <FrameName key={frames[0].id} frame={frames[0]} />
        : <p className="text-control text-ink-muted">{t('frame.namesIndependent')}</p>}
      <div className="space-y-2">
        <div className="flex gap-2 items-center text-control text-ink-muted">
          <span>{t('frame.settingsColor')}</span>
          {colors.size > 1 && <span className="text-ink-faint">{t('format.mixed')}</span>}
        </div>
        <div className="flex gap-1.5" role="group" aria-label={t('frame.settingsColor')}>
          {Object.entries(FRAME_COLORS).map(([name, color]) => <button key={name} type="button"
            data-frame-color={name} aria-label={t(colorLabels[name as keyof typeof colorLabels])}
            aria-pressed={colors.size === 1 && colors.has(name)}
            onClick={() => useStore.getState().setFrameProperties(ids, { color: name })}
            className={`w-8 h-8 flex items-center justify-center rounded-control border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${colors.size === 1 && colors.has(name) ? 'border-accent' : 'border-transparent hover:bg-wash'}`}>
            <span className={`w-4 h-4 rounded-tag ${color.dot}`} aria-hidden="true" />
          </button>)}
        </div>
      </div>
    </section>
    <div className="border-t border-line">{children}</div>
    <section className="px-4 py-3 border-t border-line space-y-3" aria-label={t('frame.settingsMovement')}>
      <h3 className="text-title font-semibold text-ink">{t('frame.settingsMovement')}</h3>
      <label data-cursor="action" className="flex items-start gap-2 text-control text-ink-muted min-h-6 leading-5">
        <input ref={carryInput} type="checkbox" checked={allCarry} aria-checked={mixedCarry ? 'mixed' : allCarry}
          data-frame-carry onChange={event => useStore.getState().setFrameProperties(ids, { carry: event.target.checked })}
          className="h-3.5 w-3.5 mt-0.5 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
        <span>{t('frame.moveContents')}{mixedCarry && <span className="ml-1 text-ink-faint">{t('frame.partlyLinked')}</span>}</span>
      </label>
    </section>
  </>;
}

export function FrameObjectActions({ frames, allowDelete = true }: { frames: ThoughtNode[]; allowDelete?: boolean }) {
  const t = useT();
  const ids = frames.map(frame => frame.id);
  const nodes = useStore(state => state.nodes);
  const canFit = frames.some(frame => frameMembers(frame, nodes).length > 0);
  return <section className="px-2 py-2 border-t border-line space-y-0.5" aria-label={t('frame.settingsActions')}>
    <button type="button" className={actionClass} data-frame-fit disabled={!canFit}
      onClick={() => useStore.getState().fitFramesToContents(ids)}><Maximize size={14} className="shrink-0" />{t('frame.fitContents')}</button>
    <button type="button" className={actionClass} data-frame-copy="only"
      onClick={() => useStore.getState().duplicateFrames(ids, false)}><Files size={14} strokeWidth={1.75} />{t('frame.copyOnly')}</button>
    <button type="button" className={actionClass} data-frame-copy="contents"
      onClick={() => useStore.getState().duplicateFrames(ids, true)}><Files size={14} strokeWidth={1.75} />{t('frame.copyWithContents')}</button>
    {allowDelete && <button type="button" className={`${actionClass} object-action-danger`} data-frame-delete aria-label={t('frame.deleteOnly')}
      onClick={() => {
        void confirmDialog({ title: t('frame.deleteOnly'), message: fmt(t('frame.deleteOnlyConfirm'), { n: ids.length }), confirmLabel: t('common.delete'), danger: true })
          .then(ok => { if (ok) useStore.getState().batchDelete(ids); });
      }}><Trash2 size={14} strokeWidth={1.75} />{t('frame.deleteOnlyAction')}</button>}
  </section>;
}
