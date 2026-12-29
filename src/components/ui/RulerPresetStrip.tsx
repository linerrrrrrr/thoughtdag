import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { useT } from '../../i18n';
import {
  OVERVIEW_RULER_STYLES, RULER_TRACK_WIDTH, rulerDesign, rulerSelection, withRulerPreset, type RulerAppearance,
} from '../../lib/ruler-design';
import { setRulerAppearance, useRulerAppearance } from '../../lib/overview-ruler-style';
import { useUiStore } from '../../lib/ui-store';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { RulerSample } from '../RulerSample';
import './RulerPresetStrip.css';

const nameKey = 'preferences:ruler-combination';

function updateEdges(row: HTMLElement) {
  row.toggleAttribute('data-fade-left', row.scrollLeft > 1);
  row.toggleAttribute('data-fade-right', row.scrollWidth - row.clientWidth - row.scrollLeft > 1);
}

function revealItem(row: HTMLElement, item: HTMLElement) {
  const margin = Math.min(32, Math.max(0, (row.clientWidth - item.offsetWidth) / 2));
  const left = item.offsetLeft - margin;
  const right = item.offsetLeft + item.offsetWidth + margin - row.clientWidth;
  if (left < row.scrollLeft) row.scrollLeft = left;
  else if (right > row.scrollLeft) row.scrollLeft = right;
}

function usePresetScroll(count: number) {
  const strip = useRef<HTMLDivElement>(null);
  const pendingAddRef = useRef(false);
  const dragRef = useRef<{ id: number; x: number; left: number } | null>(null);
  const movedRef = useRef(false);

  useLayoutEffect(() => {
    const row = strip.current!;
    const selected = row.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (selected) revealItem(row, selected.parentElement!);
    const resize = new ResizeObserver(() => updateEdges(row));
    resize.observe(row);
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1;
      const from = row.scrollLeft;
      row.scrollLeft += event.deltaY * scale;
      if (row.scrollLeft !== from) event.preventDefault();
    };
    row.addEventListener('wheel', wheel, { passive: false });
    return () => {
      resize.disconnect();
      row.removeEventListener('wheel', wheel);
    };
  }, []);

  useLayoutEffect(() => {
    const row = strip.current!;
    if (pendingAddRef.current) {
      pendingAddRef.current = false;
      row.scrollLeft = row.scrollWidth;
      row.querySelector<HTMLButtonElement>('[data-ruler-load][aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    updateEdges(row);
  }, [count]);
  return { strip, pendingAddRef, dragRef, movedRef };
}

export function RulerPresetStrip({ ruler, onRuler, title, action }: {
  ruler: RulerAppearance;
  onRuler: (next: RulerAppearance) => void;
  title: string;
  action?: ReactNode;
}) {
  const t = useT();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const draft = useUiStore(state => state.drafts[nameKey] ?? '');
  const setDraft = useUiStore(state => state.setDraft);
  const { saved = [], style } = ruler;
  const { saved: committed = [] } = useRulerAppearance();
  const { strip, pendingAddRef, dragRef, movedRef } = usePresetScroll(saved.length);
  const name = draft.trim();
  const duplicate = committed.some(item => item.name === name)
    || OVERVIEW_RULER_STYLES.some(key => t(`overviewRuler.${key}`) === name);
  const { builtin, name: selectedName } = rulerSelection(ruler);

  useDismissableLayer({
    open: editing, refs: [editor], onDismiss: () => setEditing(false),
    restoreFocusRef: trigger, dismissOnFocusOutside: true,
  });
  const add = () => {
    if (!name || duplicate) return;
    const entry = { name, params: { ...rulerDesign(ruler) } };
    // Save only this copy. The active style and pending removals belong to Apply.
    setRulerAppearance({ saved: [...committed, entry] });
    pendingAddRef.current = true;
    onRuler({ ...ruler, saved: [...saved, entry], savedName: name, design: { ...entry.params } });
    setDraft(nameKey, '');
    setEditing(false);
  };
  return <div className="settings-field-row">
    <div className="settings-choice-title">
      <span className="settings-field-title" id={id}>{title}</span>
      {action ?? (editing ? <div className="ruler-preset-editor" ref={editor}>
        {duplicate && <span className="text-meta text-ink-muted" role="status">{t('overviewRuler.duplicate')}</span>}
        <input autoFocus data-ruler-name type="text" data-editor="field" className="text-control" maxLength={44}
          placeholder={t('overviewRuler.name')} aria-label={t('overviewRuler.name')} value={draft}
          aria-invalid={duplicate || undefined} onChange={event => setDraft(nameKey, event.target.value, true)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }} />
        <button type="button" data-ruler-add data-button="primary" disabled={!name || duplicate} onClick={add}>
          {t('overviewRuler.add')}
        </button>
        <button type="button" data-button="quiet" data-icon-only aria-label={t('common.cancel')} onClick={() => setEditing(false)}>
          <X size={15} aria-hidden="true" />
        </button>
      </div> : <button type="button" ref={trigger} data-ruler-new data-button="quiet" className="text-accent"
        onClick={() => setEditing(true)}>
        <Plus size={15} aria-hidden="true" />{t('overviewRuler.custom')}
      </button>)}
    </div>
    <div ref={strip} role="group" aria-labelledby={id} data-ruler-strip data-cursor="draggable" className="ruler-preset-strip text-control"
      onScroll={event => updateEdges(event.currentTarget)}
      onPointerDown={event => {
        movedRef.current = false;
        const row = event.currentTarget;
        if (event.button !== 0 || event.pointerType !== 'mouse' || row.scrollWidth <= row.clientWidth) return;
        const button = (event.target as Element).closest('button[aria-pressed]');
        if (!button) return;
        dragRef.current = { id: event.pointerId, x: event.clientX, left: row.scrollLeft };
        button.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = dragRef.current;
        if (!start || event.pointerId !== start.id) return;
        const dx = event.clientX - start.x;
        if (!movedRef.current && Math.abs(dx) < 4) return;
        movedRef.current = true;
        const row = event.currentTarget;
        (event.target as HTMLElement).dataset.cursor = 'dragging';
        row.scrollLeft = start.left - dx * row.offsetWidth / row.getBoundingClientRect().width;
      }}
      onLostPointerCapture={event => {
        dragRef.current = null;
        delete (event.target as HTMLElement).dataset.cursor;
      }}
      onClickCapture={event => {
        if (movedRef.current && event.detail) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const item = (event.target as Element).closest<HTMLElement>('button[aria-pressed]')?.parentElement;
        if (item) revealItem(event.currentTarget, item);
      }}
      onFocus={event => {
        const item = event.target.closest<HTMLElement>('.ruler-preset-item');
        if (item && !dragRef.current) revealItem(event.currentTarget, item);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1 : -1;
        if (!buttons[next]) return;
        event.preventDefault();
        buttons[next].focus({ preventScroll: true });
      }}>
      {OVERVIEW_RULER_STYLES.map(key => <div key={key} className="ruler-preset-item">
        <button type="button" data-ruler-preset={key} aria-pressed={!selectedName && builtin === key}
          onClick={() => onRuler(withRulerPreset(ruler, key))}>
          <RulerSample style={key} width={RULER_TRACK_WIDTH.initial} />
          <span>{t(`overviewRuler.${key}`)}</span>
        </button>
      </div>)}
      {saved.map(({ name, params }, index) => <div key={'custom:' + name} className="ruler-preset-item">
        <button type="button" data-ruler-load aria-pressed={selectedName === name}
          onClick={() => onRuler({ ...ruler, design: { ...params }, savedName: name })}>
          <RulerSample sampleId={'custom-' + index} style={style} width={params.width} design={params} />
          <span className="truncate" data-tooltip={name} data-tooltip-overflow>{name}</span>
        </button>
        {!action && <button type="button" data-ruler-remove data-button="quiet" data-icon-only
          aria-label={t('common.delete') + ' ' + name}
          onClick={() => onRuler({ ...ruler, saved: saved.filter(item => item.name !== name),
            savedName: ruler.savedName === name ? undefined : ruler.savedName })}>
          <X size={13} aria-hidden="true" />
        </button>}
      </div>)}
    </div>
  </div>;
}
