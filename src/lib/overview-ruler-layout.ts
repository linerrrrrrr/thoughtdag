import { findSectionRange, indexHighlightedPassages } from './highlight-navigation';
import { indexRulerHeadings, rulerHeadingRange } from './ruler-heading-navigation';
import { rulerGeometry, type OverviewRulerMark } from './overview-ruler';
import { readingAreas, rulerScroller } from './ruler-reading';
import type { RulerSource } from './ruler-ports';

export interface RulerLayout {
  source?: RulerSource;
  height: number;
  borderRight: number;
  top: number;
  bottom: number;
  // Insets are relative to the mark projection, which can be shorter or
  // longer than the painted rail. Negative insets extend the rail outward.
  nodeTrack: { top: number; bottom: number };
  contentTrack: { top: number; bottom: number };
  scrollport?: HTMLElement;
  /** Track pixels. Unmeasured passages use their fraction within the same text viewport. */
  tops: Map<string, number>;
}

/** A full scrollable document occupies the span of its viewport on the ruler.
 * Apply the same projection inside-out for nested scroll panes. */
function passageSpan(range: Range, card: HTMLElement, track: Pick<DOMRect, 'top' | 'height'>, height: number): [number, number] | undefined {
  const rect = range.getBoundingClientRect();
  if (!rect.height || !track.height) return;
  let y = rect.top, length = rect.height;
  for (let el = range.startContainer.parentElement; el && el !== card; el = el.parentElement) {
    if (!el.clientHeight || el.scrollHeight <= el.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
    const box = el.getBoundingClientRect();
    const scale = box.height / el.offsetHeight;
    const top = box.top + el.clientTop * scale;
    const ratio = el.clientHeight / el.scrollHeight;
    y = top + (y - top + el.scrollTop * scale) * ratio;
    length *= ratio;
  }
  const position = (v: number) => Math.max(0, Math.min(height, (v - track.top) * height / track.height));
  return [position(y), position(y + length)];
}

export type RulerTextSurface = 'conversation' | 'markdown';

/** Measure the track and its mounted passages in the same layout pass. A resize
 * reuses live ranges. Only an edit or disclosure changes the text index. */
export function observeRulerLayout(ruler: HTMLElement, marks: OverviewRulerMark[], surface: RulerTextSurface | undefined,
  fillRange: boolean, publish: (layout: RulerLayout) => void) {
  const card = ruler.parentElement!;
  const body = surface && card.querySelector(surface === 'markdown' ? '.material-content' : '[data-thought-body]');
  const includesQuestion = marks.some(m => m.source === 'question');
  const ranges = new Map<string, Range>();
  let readingBody: Element | null | undefined;
  const measure = () => {
    // Measure independently from the previous ruler, including when switching
    // between the full card and a narrower scrollport.
    const block = ruler.offsetParent instanceof HTMLElement ? ruler.offsetParent : card;
    const bounds = block.getBoundingClientRect();
    const shell = card.getBoundingClientRect();
    const style = getComputedStyle(block);
    const zoom = bounds.width / block.offsetWidth || 1;
    const scrollport = rulerScroller(card);
    const nodeTop = shell.top + rulerGeometry.inset * zoom;
    const nodeBottom = shell.bottom - rulerGeometry.inset * zoom;
    let contentTop = nodeTop;
    let contentBottom = nodeBottom;
    if (scrollport) {
      // A scrollport can have its own CSS zoom. Exclude borders and a
      // horizontal scrollbar without rounding fractional pane heights.
      const frame = scrollport.getBoundingClientRect();
      const unit = frame.height / scrollport.offsetHeight || zoom;
      const paneStyle = getComputedStyle(scrollport);
      const borderTop = parseFloat(paneStyle.borderTopWidth);
      const borderBottom = parseFloat(paneStyle.borderBottomWidth);
      const horizontal = scrollport.offsetHeight - scrollport.clientHeight - borderTop - borderBottom;
      contentTop = frame.top + borderTop * unit;
      contentBottom = horizontal > 1 ? contentTop + scrollport.clientHeight * unit : frame.bottom - borderBottom * unit;
    }
    const top = fillRange ? nodeTop : contentTop;
    const bottom = fillRange ? nodeBottom : contentBottom;
    const track = { top, height: Math.max(0, bottom - top) };
    const height = track.height / zoom;
    const box = !fillRange && scrollport ? track : readingBody?.getBoundingClientRect();
    const from = box && track.height ? Math.max(0, (box.top - top) / zoom) : 0;
    const to = box && track.height ? Math.min(height, (box.top + box.height - top) / zoom) : 0;
    const source = to > from + .5 ? { from, to } : undefined;
    const tops = new Map<string, number>();
    for (const [id, range] of ranges) {
      const span = passageSpan(range, card, track, height);
      if (!span) continue;
      tops.set(id, (span[0] + span[1]) / 2);
    }
    if (source && tops.size < marks.length) {
      for (const mark of marks) if (!tops.has(mark.id)) tops.set(mark.id, from + mark.fraction * (to - from));
    }
    publish({ height, tops, source, scrollport,
      nodeTrack: { top: (nodeTop - top) / zoom, bottom: (bottom - nodeBottom) / zoom },
      contentTrack: { top: (contentTop - top) / zoom, bottom: (bottom - contentBottom) / zoom },
      borderRight: parseFloat(style.borderRightWidth) + (shell.right - bounds.right) / zoom,
      top: (top - bounds.top) / zoom - parseFloat(style.borderTopWidth),
      bottom: (bounds.bottom - bottom) / zoom - parseFloat(style.borderBottomWidth) });
  };
  // Only observe the source. Moving or resizing the ruler itself must not
  // remeasure text at a new scroll offset or feed back into layout.
  const resize = new ResizeObserver(measure);
  const bind = () => {
    ranges.clear();
    resize.disconnect();
    resize.observe(card);
    for (const child of card.children) if (child !== ruler) resize.observe(child);
    for (const pane of card.querySelectorAll<HTMLElement>(readingAreas)) {
      resize.observe(pane);
      if (pane.firstElementChild) resize.observe(pane.firstElementChild);
    }
    if (body) {
      // Determine the source before collecting samples. A fixed prompt above
      // the answer is outside the scrolling text, even with no headings.
      readingBody = surface === 'markdown' ? body.querySelector('[data-content-body]') ?? body :
        includesQuestion ? body : body.querySelector('[data-conversation-split]:not([data-continuous-reading]) [data-conversation-split-answer]') ?? body;
      resize.observe(readingBody);
      for (const turn of ['question', 'response'] as const) {
        const turnMarks = marks.filter(mark => !mark.attachmentId && (mark.source ?? 'response') === turn);
        if (!turnMarks.length) continue;
        const selector = surface === 'markdown' ? '[data-content-body] .markdown-body' : `[data-highlight-turn="${turn}"]`;
        const scopes = body.querySelectorAll<HTMLElement>(selector);
        const find = turnMarks.some(mark => !mark.chapter || mark.section) ? indexHighlightedPassages(scopes) : undefined;
        const findHeading = turnMarks.some(mark => mark.chapter && !mark.section) ? indexRulerHeadings(scopes) : undefined;
        const occurrences = new Map<string, Range[]>();
        for (const mark of turnMarks) {
          if (mark.chapter) {
            if (mark.section) {
              const range = findSectionRange(scopes, mark.section, find);
              if (range) ranges.set(mark.id, range);
              continue;
            }
            const heading = findHeading?.(mark);
            if (heading) ranges.set(mark.id, rulerHeadingRange(heading));
            continue;
          }
          const key = JSON.stringify([mark.guidanceId, mark.text]);
          const matches = occurrences.get(key) ?? [...find!(mark.text, mark.guidanceId)];
          occurrences.set(key, matches);
          const range = matches[mark.occurrence ?? 0];
          if (range) ranges.set(mark.id, range);
        }
      }
      for (const range of ranges.values()) {
        for (let el = range.startContainer.parentElement; el && el !== card; el = el.parentElement) resize.observe(el);
      }
    }
    measure();
  };
  bind();
  const mutation = new MutationObserver(events => {
    // File previews can replace the text fallback with a PDF viewport after
    // mounting. Ignore virtual page churn and the ruler's own paint updates.
    if (body || events.some(event => {
      if (ruler.contains(event.target)) return false;
      if (event.target instanceof Element && event.target.matches(readingAreas)) return true;
      return [...event.addedNodes, ...event.removedNodes].some(child =>
        child instanceof Element && (child.matches(readingAreas) || child.querySelector(readingAreas)));
    })) bind();
  });
  if (body) mutation.observe(body, { childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ['data-continuous-reading'] });
  else mutation.observe(card, { childList: true, subtree: true });
  return () => { resize.disconnect(); mutation.disconnect(); };
}
