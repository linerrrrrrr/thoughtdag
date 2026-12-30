import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { observeSlideThumbnails } from '../lib/office-slides';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import './OfficeSheetTabs.css';

function revealSelection(view: HTMLElement, list: HTMLElement) {
  const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!tab) return;
  // Scroll just the tabs, in their local coordinates even on a zoomed canvas.
  const left = tab.offsetLeft;
  const right = left + tab.offsetWidth - view.clientWidth;
  if (left < view.scrollLeft) view.scrollLeft = left;
  else if (right > view.scrollLeft) view.scrollLeft = right;
}

export default function OfficeSheetTabs({ sheets, activeId, onSelect, slides }: {
  sheets: readonly { id: string; title: string }[];
  slides?: PDFDocumentProxy;
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const activeIndex = sheets.findIndex(sheet => sheet.id === activeId);

  useEffect(() => {
    if (slides && tabs.current) return observeSlideThumbnails(tabs.current, slides);
  }, [slides]);

  function updateEdges(view: HTMLElement) {
    setCanLeft(view.scrollLeft > 1);
    setCanRight(view.scrollWidth - view.clientWidth - view.scrollLeft > 1);
  }

  useLayoutEffect(() => {
    const bar = root.current!, view = viewport.current!, list = tabs.current!;
    const measure = () => {
      // Compare with the entire bar so arrows disappear as soon as all tabs fit.
      setOverflow(list.offsetWidth > bar.clientWidth + 1);
      revealSelection(view, list);
      updateEdges(view);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(bar);
    resize.observe(view);
    resize.observe(list);
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      if (view.scrollWidth <= view.clientWidth) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientWidth : 1;
      view.scrollLeft += event.deltaY * scale;
    }
    bar.addEventListener('wheel', wheel, { passive: false });
    return () => {
      resize.disconnect();
      bar.removeEventListener('wheel', wheel);
    };
  }, []);

  useLayoutEffect(() => {
    revealSelection(viewport.current!, tabs.current!);
  }, [activeId, activeIndex, overflow]);

  function scroll(direction: number) {
    const view = viewport.current!;
    view.scrollLeft += direction * view.clientWidth * 0.8;
  }

  return <div ref={root} className="office-sheet-tabs text-meta nodrag nopan nowheel"
    data-office-sheet-tabs={slides ? undefined : ''} data-office-slide-tabs={slides ? '' : undefined}
    data-type-surface="material-control" data-node-control
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    {overflow && <button type="button" data-office-sheet-scroll="left" aria-label={t(slides ? 'officeDocument.scrollSlidesLeft' : 'officeDocument.scrollSheetsLeft')}
      disabled={!canLeft} onClick={() => scroll(-1)}><ChevronLeft size={14} /></button>}
    <div className="office-sheet-window tdag-noscrollbar" ref={viewport} onScroll={event => updateEdges(event.currentTarget)}>
      <div ref={tabs} role="tablist" aria-label={t(slides ? 'officeDocument.slideTabs' : 'officeDocument.sheetTabs')}>
        {sheets.map(({ id, title }, index) => <button key={id} type="button" role="tab"
          data-office-sheet={slides ? undefined : id} data-office-slide={slides ? id : undefined} aria-label={slides ? title : undefined}
          aria-selected={index === activeIndex} tabIndex={index === Math.max(0, activeIndex) ? 0 : -1}
          data-tooltip={title} data-tooltip-overflow={!slides || undefined} onClick={() => onSelect(id)}
          onKeyDown={event => {
            if (isImeComposing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
            const count = sheets.length;
            let next: number;
            switch (event.key) {
              case 'ArrowLeft': next = (index + count - 1) % count; break;
              case 'ArrowRight': next = (index + 1) % count; break;
              case 'Home': next = 0; break;
              case 'End': next = count - 1; break;
              default: return;
            }
            event.preventDefault();
            event.stopPropagation();
            (tabs.current!.children[next] as HTMLButtonElement).focus({ preventScroll: true });
            onSelect(sheets[next].id);
          }}>{slides ? <>
            <canvas data-slide-thumbnail={id} width={0} height={0} aria-hidden />
            <span aria-hidden className="tabular-nums">{id}</span>
          </> : title}</button>)}
      </div>
    </div>
    {overflow && <button type="button" data-office-sheet-scroll="right" aria-label={t(slides ? 'officeDocument.scrollSlidesRight' : 'officeDocument.scrollSheetsRight')}
      disabled={!canRight} onClick={() => scroll(1)}><ChevronRight size={14} /></button>}
  </div>;
}
