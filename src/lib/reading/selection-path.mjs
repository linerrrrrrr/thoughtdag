// Index only the characters with evidence during this drag, never whole PDF pages.
// Compact offsets use UTF-16, as in the text layer and selection journal.
export function createPath() {
  const seen = new Map(),
    revisits = [];
  let first,
    last,
    peak,
    run,
    repeat,
    turn = 0,
    advances = 0,
    continuous = true,
    backing = false;

  function record(page, start, end) {
    let visited = seen.get(page);
    if (!visited) seen.set(page, (visited = new Map()));
    for (let i = start; i < end; i++) {
      const earlier = visited.get(i);
      if (earlier === turn) continue;
      visited.set(i, turn);
      if (earlier === undefined) continue;
      if (!repeat) {
        repeat = [];
        revisits.push(repeat);
      }
      const tail = repeat.at(-1);
      if (tail && tail[0] === page && tail[2] === i) tail[2]++;
      else repeat.push([page, i, i + 1]);
    }
  }

  function move(span, now, idx) {
    if (!span || !idx || span[0] !== idx.page) {
      continuous = false;
      run = last = null;
      return;
    }
    const [page, start, end] = span;
    const here = { page, start, end, now };
    if (!first) {
      const i = idx.spans.findLastIndex((s) => s.start <= start);
      if (i < 0) continuous = false;
      first = { ...here, part: idx.spans[i]?.start, limit: idx.spans[i + 1]?.start ?? idx.text.length, text: idx.text };
    }
    if (page !== first.page || end > first.limit || (last && start < last.start)) continuous = false;
    if (peak && (page < peak.page || (page === peak.page && peak.start - start >= 4))) {
      // A real rewind starts another pass. Small corrections stay in the same one.
      if (!backing) {
        turn++;
        repeat = null;
      }
      backing = true;
      run = null;
      peak = here;
    }
    if (!peak || page > peak.page || (page === peak.page && start > peak.start)) peak = here;
    if (last) {
      const ms = now - last.now,
        delta = start - last.start;
      if (page === last.page && delta === 0) {
        // Explicit stationary observations do not extend the speed sample.
        if (ms >= 400) record(page, start, end);
        return;
      }
      if (ms <= 0 || ms > 2500 || (delta >= 4 && ms < 20 * delta)) continuous = false;
      if (page > last.page || (page === last.page && delta > 0)) backing = false;
      advances++;
      // Never fill a fast sweep or a page jump with guessed visits. Require
      // consecutive local advances before committing the first slow segment.
      if (page === last.page && delta > 0 && delta <= 8 && ms >= 80 * delta && ms <= 2500) {
        run ??= { start: last.start, at: last.now, steps: 0 };
        run.steps++;
        if (run.steps >= 2 && now - run.at >= 320) {
          record(page, run.start, end);
          run.start = end;
        }
      } else run = null;
    }
    last = here;
  }

  function finish() {
    const result = { retracted: turn > 0, revisits };
    if (!continuous || !last || advances < 4) return result;
    const n = first.text.slice(first.start, last.end).match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    const seconds = (last.now - first.now) / 1000,
      rate = n / seconds;
    if (n >= 12 && n <= 180 && seconds >= 2 && seconds <= 45 && rate >= 2 && rate <= 10) {
      result.sample = { paragraph: first.page * 2 ** 32 + first.part, rate: Math.round(rate * 10) / 10 };
    }
    return result;
  }
  return { move, finish };
}
