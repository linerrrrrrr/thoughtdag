import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ThoughtData } from '../../types';
import { fmt, useT } from '../../i18n';
import { overviewRulerTicks, rulerDisplay, rulerGeometry, type OverviewRulerMark } from '../../lib/overview-ruler';
import { useUiStore } from '../../lib/ui-store';
import PdfLayerPicker from '../PdfLayerPicker';
import './ReadingRuler.css';

/** The open document shares the node's visibility preferences and chapter IDs, but has no connection ports. */
export default function ReadingRuler({ nodeId, data, fileId, turn }: {
  nodeId: string; data: ThoughtData; fileId?: string; turn?: 'question' | 'response';
}) {
  const t = useT();
  const rail = useRef<HTMLDivElement>(null);
  const [height, measure] = useState(0);
  const [picker, show] = useState<{ id: string; anchor: HTMLElement }>();
  const marks = useMemo(() => {
    if (!fileId) return rulerDisplay(data).visible.filter(mark =>
      !mark.attachmentId && (!turn || (mark.source ?? 'response') === turn));
    const file = data.attachments?.find(item => item.id === fileId);
    if (!file || data.rulerOptions?.hidden) return [];
    // A reader shows only the active document, even on a node with several attachments.
    const single = data.attachments?.length === 1 && !data.question && !data.response ? data
      : { ...data, stepKind: 'file' as const, question: '', response: '', attachments: [file] };
    const display = rulerDisplay(single);
    return display.visible.filter(mark => mark.attachmentId === fileId);
  }, [data, fileId, turn]);
  const visible = marks.length > 0;
  useLayoutEffect(() => {
    if (!visible || !rail.current) return;
    const watch = new ResizeObserver(([entry]) => measure(entry.contentRect.height));
    watch.observe(rail.current);
    return () => watch.disconnect();
  }, [visible]);
  const ticks = useMemo(() => overviewRulerTicks(marks, height), [marks, height]);
  if (!visible) return null;
  const choices = picker && ticks.find(tick => tick.mark.id === picker.id)?.members;
  function jump(mark: OverviewRulerMark) {
    show(undefined);
    useUiStore.getState().setReaderNodeId(nodeId, { rulerMark: { ...mark }, attachmentId: turn ? undefined : fileId ?? '', conversationTurn: turn });
  }
  const hit = Math.min(rulerGeometry.hitHeight, height / Math.max(1, ticks.length - 1));
  return <div className="reader-ruler" data-reader-ruler role="group" aria-label={t('overviewRuler.title')} ref={rail}>
    {ticks.map(({ mark, top, members }) => {
      const title = mark.text.trim().slice(0, 160) || t('overviewRuler.area');
      const text = mark.page ? fmt(t('overviewRuler.page'), { page: mark.page, text: title }) : title;
      const label = members ? fmt(t(mark.chapter ? 'structure.pickHeading' : 'pdfDocument.chooseJump'), { n: members.length }) + ' · ' + text
        : mark.chapter ? fmt(t('structure.jump'), { level: mark.chapter.depth, text }) : fmt(t('overviewRuler.jump'), { text });
      return <button type="button" key={mark.id} data-reader-tick={mark.id} data-kind={mark.chapter?.kind ?? 'highlight'}
        aria-label={label} data-tooltip={label} aria-haspopup={members ? 'dialog' : undefined}
        aria-expanded={members ? !!choices && picker?.id === mark.id : undefined}
        style={{ top, height: hit }} onClick={e => members ? show({ id: mark.id, anchor: e.currentTarget }) : jump(mark)} />;
    })}
    {picker && choices && <PdfLayerPicker entries={choices} anchor={picker.anchor} action="jump"
      chapters={!!choices[0].chapter} onPick={jump} onClose={() => show(undefined)} />}
  </div>;
}
