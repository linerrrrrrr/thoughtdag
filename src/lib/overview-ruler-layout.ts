import { indexHighlightedPassages } from './highlight-navigation';
import { indexRulerHeadings, rulerHeadingRange } from './ruler-heading-navigation';
import type { OverviewRulerMark } from './overview-ruler';

export interface RulerLayout {
  height: number;
  borderRight: number;
  borderTop: number;
  borderBottom: number;
  /** CSS pixels from the top of this track. Unmounted passages have no entry. */
  tops: Map<string, number>;
}

/** A full scrollable document occupies the span of its viewport on the ruler.
 * Apply the same projection inside-out for nested scroll panes. */
function passageTop(range: Range, card: HTMLElement, track: DOMRect, height: number) {
  const rect = range.getBoundingClientRect();
  if (!rect.height || !track.height) return;
  let y = rect.top + rect.height / 2;
  for (let el = range.startContainer.parentElement; el && el !== card; el = el.parentElement) {
    if (!el.clientHeight || el.scrollHeight <= el.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
    const box = el.getBoundingClientRect();
    const scale = box.height / el.offsetHeight;
    const top = box.top + el.clientTop * scale;
    y = top + (y - top + el.scrollTop * scale) * el.clientHeight / el.scrollHeight;
  }
  return Math.max(0, Math.min(height, (y - track.top) * height / track.height));
}

export type RulerTextSurface = 'conversation' | 'markdown';

/** Measure the track and its mounted passages in the same layout pass. A resize
 * reuses live ranges. Only an edit or disclosure changes the text index. */
export function observeRulerLayout(ruler: HTMLElement, marks: OverviewRulerMark[], surface: RulerTextSurface | undefined,
  publish: (layout: RulerLayout) => void) {
  const card = ruler.parentElement!;
  const body = surface && card.querySelector(surface === 'markdown' ? '.material-content' : '[data-thought-body]');
  const ranges = new Map<string, Range>();
  const measure = () => {
    const height = ruler.clientHeight;
    const track = ruler.getBoundingClientRect();
    const tops = new Map<string, number>();
    for (const [id, range] of ranges) {
      const top = passageTop(range, card, track, height);
      if (top !== undefined) tops.set(id, top);
    }
    // Full material cards place absolute children against the React Flow
    // wrapper. Conversation and overview shells establish their own block.
    const block = ruler.offsetParent instanceof HTMLElement ? ruler.offsetParent : card;
    const style = getComputedStyle(block);
    const bounds = block.getBoundingClientRect();
    const shell = card.getBoundingClientRect();
    const zoom = bounds.width / block.offsetWidth || 1;
    publish({ height, tops,
      borderRight: parseFloat(style.borderRightWidth) + (shell.right - bounds.right) / zoom,
      borderTop: parseFloat(style.borderTopWidth) + (bounds.top - shell.top) / zoom,
      borderBottom: parseFloat(style.borderBottomWidth) + (shell.bottom - bounds.bottom) / zoom });
  };
  const resize = new ResizeObserver(measure);
  const bind = () => {
    ranges.clear();
    resize.disconnect();
    resize.observe(card);
    resize.observe(ruler);
    if (body) {
      for (const turn of ['question', 'response'] as const) {
        const turnMarks = marks.filter(mark => !mark.attachmentId && (mark.source ?? 'response') === turn);
        if (!turnMarks.length) continue;
        const selector = surface === 'markdown' ? '[data-content-body] .markdown-body' : `[data-highlight-turn="${turn}"]`;
        const scopes = body.querySelectorAll<HTMLElement>(selector);
        const find = turnMarks.some(mark => !mark.chapter) ? indexHighlightedPassages(scopes) : undefined;
        const findHeading = turnMarks.some(mark => mark.chapter) ? indexRulerHeadings(scopes) : undefined;
        const occurrences = new Map<string, Range[]>();
        for (const mark of turnMarks) {
          if (mark.chapter) {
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
      for (const child of card.children) resize.observe(child);
      for (const range of ranges.values()) {
        for (let el = range.startContainer.parentElement; el && el !== card; el = el.parentElement) resize.observe(el);
      }
    }
    measure();
  };
  bind();
  const mutation = new MutationObserver(bind);
  if (body) mutation.observe(body, { childList: true, characterData: true, subtree: true });
  return () => { resize.disconnect(); mutation.disconnect(); };
}
