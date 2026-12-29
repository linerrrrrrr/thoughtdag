import { inferGap, makeBook, runsOf, paceFrom, settleMs, maxPauseMs, maxGapMs } from './silent-reading.ts';
export { createPath } from './selection-path.mjs';

// The index belongs to a single gap, including only rendered pages. The journal
// gets compact offsets and allocated time, never the text or a pointer trace.
export function allocate(before, right, record) {
  const [first, lo] = before.left,
    [last, hi] = right;
  if (last < first || (first === last && hi <= lo) || last - first > 300) return;
  const parts = [];
  for (let page = first; page <= last; page++) {
    const entries = before.pages.get(page);
    if (!entries) return;
    for (const p of entries) {
      if ((page === first && p.end <= lo) || (page === last && p.start >= hi)) continue;
      if (p.ambiguous || parts.length >= 300) return;
      const start = page === first ? Math.max(lo, p.start) : p.start;
      const end = page === last ? Math.min(hi, p.end) : p.end;
      parts.push({
        ...p,
        page,
        start,
        end,
        paragraph: parts.length + 1,
        text: p.text.slice(start - p.start, end - p.start),
      });
    }
  }
  if (!parts.length || (parts[0].page !== first && first + 1 !== parts[0].page)) return;
  const frames = before.frames.map(({ start, end, visible }) => ({
    start,
    end,
    runs: runsOf(parts.flatMap((part, i) => (visible.has(part.id) ? [i] : []))),
  }));
  const gap = {
    v: 1,
    at: before.at,
    span: before.span,
    pace: before.pace,
    frames,
    left: { id: parts[0].id, offset: 0 },
    right: { id: parts.at(-1).id, offset: parts.at(-1).text.length },
  };
  return inferGap(makeBook(parts), gap, (part, start, ms) => {
    record(before.at + start, { spans: [[part.page, part.start, part.end]], ms, rate: gap.pace.rate });
  });
}

export function observeSelections({ visible, layersInRect, indexPage, journal, paused, blocked, guide }) {
  let pending;
  function valid(v) {
    return v.el.isConnected && !document.hidden && document.hasFocus() && !paused(v) && !blocked();
  }
  function cancel() {
    if (!pending) return;
    clearTimeout(pending.expiry);
    clearTimeout(pending.settle);
    pending.observer.disconnect();
    pending = undefined;
  }
  function elapsed(g) {
    return Math.round(performance.now() - g.start);
  }
  function close(g, at) {
    if (g.frame && g.frame.start < at) g.frames.push({ ...g.frame, end: at });
    g.frame = null;
  }
  function measure(g) {
    if (g !== pending || !valid(g.v)) return cancel();
    const area = visible(g.v);
    if (!area) return cancel();
    const exposed = new Set();
    for (const layer of layersInRect(g.v, area)) {
      const idx = indexPage(layer);
      if (idx.page < g.left[0] || !idx.text) continue;
      if (g.pages.size > 30) return cancel();
      const parts = [];
      let prev;
      for (const [i, entry] of idx.spans.entries()) {
        const start = entry.start,
          end = idx.spans[i + 1]?.start ?? idx.text.length;
        const id = idx.page + ':' + start;
        const b = entry.span.getBoundingClientRect();
        const ambiguous = !!prev && b.bottom < prev.top;
        prev = b;
        parts.push({ id, start, end, ambiguous, text: idx.text.slice(start, end) });
        const x = Math.max(area.left, b.left),
          y = Math.max(area.top, b.top);
        const w = Math.min(area.right, b.right) - x,
          h = Math.min(area.bottom, b.bottom) - y;
        if (w <= 0 || h <= 0 || w * h < 0.8 * b.width * b.height) continue;
        const cx = x + w / 2,
          cy = y + h / 2;
        let hit = document.elementFromPoint(cx, cy);
        if (guide.contains(hit)) hit = document.elementsFromPoint(cx, cy).find((el) => !guide.contains(el));
        if (layer.contains(hit)) exposed.add(id);
      }
      const old = g.pages.get(idx.page);
      if (old && (old.length !== parts.length || parts.some((p, i) => old[i].text !== p.text))) return cancel();
      g.pages.set(idx.page, parts);
    }
    g.frame = { start: elapsed(g), visible: exposed };
  }
  function expire(g) {
    clearTimeout(g.expiry);
    g.expiry = setTimeout(cancel, Math.min(maxPauseMs, maxGapMs - elapsed(g)));
  }
  function scroll() {
    const g = pending;
    if (!g) return;
    const sc = g.v.sc;
    if (sc.scrollTop < g.top - 1 || sc.scrollLeft !== g.x || g.frames.length >= 80 || elapsed(g) > maxGapMs)
      return cancel();
    g.top = sc.scrollTop;
    close(g, elapsed(g));
    clearTimeout(g.settle);
    expire(g);
    g.settle = setTimeout(() => measure(g), settleMs);
  }
  // End the candidate interval on pointer down. Only a confirmed forward
  // selection on this same surface can subsequently allocate it.
  function take(v) {
    const g = pending;
    if (!g) return;
    cancel();
    if (g.v !== v || !valid(v)) return;
    g.span = elapsed(g);
    close(g, g.span);
    if (
      g.span > maxGapMs ||
      Math.abs(Date.now() - g.at - g.span) > 1500 ||
      new Date(g.at).toDateString() !== new Date().toDateString()
    )
      return;
    return g;
  }
  function commit(v, current, prior, path, forward) {
    const { pass, spans } = current;
    for (const visit of path.revisits) journal(v, 'revisit', { pass, spans: visit });
    if (!forward || path.retracted || !valid(v) || spans.some((p) => p[1] == null)) return;
    const [page, , end] = spans.at(-1);
    if (prior)
      allocate(prior, spans[0], (at, fields) => journal(v, 'inferred', { ...fields, from: prior.pass, pass }, at));
    const samples = (v.book.samples ??= []);
    if (path.sample) {
      samples.unshift(path.sample);
      samples.splice(160);
    }
    const g = (pending = {
      v,
      pass,
      at: Date.now(),
      start: performance.now(),
      left: [page, end],
      pace: paceFrom(samples),
      top: v.sc.scrollTop,
      x: v.sc.scrollLeft,
      frames: [],
      pages: new Map(),
      observer: new MutationObserver((changes) => {
        if (
          pending === g &&
          changes.some(
            (c) =>
              c.target.closest?.('.tdag-textlayer') ||
              [...c.addedNodes, ...c.removedNodes].some(
                (n) => n.matches?.('.tdag-textlayer') || n.querySelector?.('.tdag-textlayer')
              )
          )
        )
          scroll();
      }),
    });
    g.observer.observe(v.view, { subtree: true, childList: true });
    expire(g);
    measure(g);
  }
  return { cancel, commit, take, scroll };
}
