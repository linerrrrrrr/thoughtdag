import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combine } from '../src/components/pdf-reading/combine.mjs';
import { daily, totals, project } from '../src/components/pdf-reading/summary.mjs';
import { dayOffset, pinDay, visibleDays, weekStart } from '../src/components/pdf-reading/canvas-days.ts';
import { createPath } from '../src/lib/reading/selection-path.mjs';
import {
  makeBook,
  inferGap,
  paceFrom,
  rangeUnits,
  runsOf,
  baseline,
  isVisible,
} from '../src/lib/reading/silent-reading.ts';
test('A rolling 30-day trend follows the local calendar across months and years', () => {
  assert.equal(weekStart('2024-01-02', -1), '2023-12-25');
  assert.equal(weekStart('2024-03-10'), '2024-03-04');
  assert.equal(dayOffset('2024-03-01', -1), '2024-02-29');
  const today = '2027-01-02';
  const range = visibleDays(today, 5, null);
  assert.equal(range.viewFrom, '2026-12-04');
  assert.equal(range.viewTo, today);
  assert.equal(range.start, '2026-11-30');
  assert.equal(range.end, today);
  const earlier = pinDay('2026-11-30', today, 5, range);
  const shifted = visibleDays(today, 5, earlier);
  assert.equal(shifted.viewTo, '2026-12-29');
  assert.equal(shifted.start, range.start);
  assert.equal(visibleDays(today, 2, earlier).start, earlier.day);
  assert.deepEqual(visibleDays(today, 5, earlier), shifted);
  assert.deepEqual(visibleDays(today, 5, pinDay(today, today, 5, shifted)), range);
  const narrow = visibleDays(today, 2, null);
  const old = pinDay(narrow.viewFrom, today, 2, narrow);
  for (const rows of [0, 1, 2, 3, 8, 13]) {
    const { start, end, viewFrom, viewTo } = visibleDays(today, rows, old);
    assert.ok(start <= old.day && old.day <= end && end <= today);
    assert.equal(viewFrom, narrow.viewFrom);
    assert.equal(viewTo, narrow.viewTo);
  }
});

function scenario(mode, seconds, rate = 5) {
  const book = makeBook(
    [1, 40, 80, 1].map((n, i) => ({
      paragraph: i + 1,
      page: i < 2 ? 1 : 2,
      id: String(i + 1),
      text: '字'.repeat(n),
    }))
  );
  const span = seconds * 1000,
    available = Math.max(0, span - 2000);
  const cut = mode === 'early' ? Math.min(5000, Math.floor(available / 3)) : Math.round(available / 3);
  const frames =
    mode === 'early'
      ? [
          { start: 0, end: cut, runs: [[1, 1]] },
          { start: cut + 2000, end: span, runs: [[2, 2]] },
        ]
      : [
          { start: 0, end: cut, runs: [[1, 2]] },
          { start: cut + 2000, end: span, runs: [[1, 2]] },
        ];
  const gap = {
    v: 1,
    at: 0,
    span,
    pace: { rate, samples: 0 },
    frames: mode === 'away' ? [] : frames,
    left: { id: '1', offset: 1 },
    right: { id: '4', offset: 0 },
    interrupted: mode === 'away',
  };
  return { gap, result: inferGap(book, gap) };
}

test('Only visible intervals between valid selections are allocated', () => {
  const view = (start, end, ...runs) => ({ start, end, runs });
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  function conserve(r) {
    assert.equal(r.span, r.excluded + r.ms + r.undecided);
    assert.equal(r.stable, r.ms + r.undecided);
    assert.equal(r.ms, sum(Object.values(r.parts)));
    assert.equal(r.ms, sum(r.rows.map((z) => z.ms)));
    assert.ok(r.ms >= 0 && r.undecided >= 0 && r.excluded >= 0);
    assert.ok(sum(r.rows.map((z) => z.quota)) <= r.stable);
    for (const z of r.rows) {
      assert.ok(z.ms <= z.quota && z.ms <= z.visible && z.visible <= r.stable);
      assert.equal(z.visible, sum(z.windows.map(([a, b]) => b - a)));
    }
  }
  function check(mode, sec, expected) {
    const { result: r } = scenario(mode, sec);
    conserve(r);
    const actual = [r.reason, r.ms, r.undecided, r.excluded, ...r.rows.map((z) => z.ms)];
    assert.deepEqual(actual, expected);
  }
  check('forward', 26, ['normal', 24000, 0, 2000, 8000, 16000]);
  check('early', 26, ['partial', 21000, 3000, 2000, 5000, 16000]);
  check('away', 26, ['interrupted', 0, 0, 26000, 0, 0]);
  check('skip', 4, ['short', 0, 2000, 2000, 0, 0]);
  check('forward', 14, ['normal', 12000, 0, 2000, 4000, 8000]);
  check('forward', 13, ['short', 0, 11000, 2000, 0, 0]);
  check('forward', 56, ['limited', 24000, 30000, 2000, 8000, 16000]);
  const book = makeBook([
    { paragraph: 1, page: 1, id: 'a', text: '前面读完。中间' },
    { paragraph: 1, page: 1, id: 'b', text: '一二三四，' },
    { paragraph: 2, page: 2, id: 'c', text: '五六七八九十。' },
    { paragraph: 3, page: 2, id: 'd', text: '后来。' },
  ]);
  const A = (id, offset = 0) => ({ id, offset });
  const gap = {
    v: 1,
    at: 0,
    left: A('a', 5),
    right: A('c', 6),
    pace: baseline,
    span: 2400,
    frames: [view(0, 1000, [0, 2]), view(1000, 2400, [0, 2])],
  };
  const run = (patch, reason, target, record = book) => {
    const result = inferGap(record, { ...gap, ...patch });
    conserve(result);
    assert.equal(result.reason, reason);
    assert.equal(result.ms, target);
    return result;
  };
  assert.deepEqual(run({}, 'normal', 2400).parts, { a: 400, b: 800, c: 1200 });
  assert.equal(rangeUnits(book, A('a', 5), A('c', 6)), 12);
  assert.equal(rangeUnits(book, A('a', 0), A('a', 4)), 4);
  assert.equal(rangeUnits(book, A('c', 2), A('b')), 0);
  run({ right: A('a', 4) }, 'reverse', 0);
  run({ right: A('missing') }, 'jump', 0);
  run({ right: A('b', 0) }, 'empty', 0);
  run({ frames: [] }, 'hidden', 0);
  run({ frames: [view(0, 2400, [3, 3])] }, 'hidden', 0);
  run({ frames: [view(0, 2250, [3, 3]), view(2250, 2400, [0, 2])] }, 'short', 0);
  run({ frames: [view(0, 2400, [2, 2])] }, 'partial', 1200);
  run({ frames: [view(0, 2400, [0, 2]), view(1600, 2300, [0, 2])] }, 'normal', 2400);
  run({ frames: [view(0, 1200, [2, 2]), view(1200, 2400, [0, 1])] }, 'partial', 1200);
  run({ span: 96000, frames: [view(0, 96000, [0, 2])] }, 'long', 0);
  run({ span: 301000 }, 'long', 0);
  run({ interrupted: true }, 'interrupted', 0);
  const hole = makeBook(book.parts.map((q, i) => ({ ...q, paragraph: i === 1 ? 0 : q.paragraph })));
  run({}, 'jump', 0, hole);
  const missing = makeBook(book.parts.map((q, i) => ({ ...q, paragraph: i === 2 ? 7 : q.paragraph })));
  run({}, 'jump', 0, missing);
  const crowded = Array.from({ length: 28 }, (_, i) => ({ paragraph: i + 1, rate: 9 }));
  assert.deepEqual(paceFrom(crowded.slice(0, 5)), { rate: 5, samples: 5 });
  assert.deepEqual(paceFrom(crowded.slice(0, 6)), { rate: 7, samples: 6 });
  assert.deepEqual(paceFrom(crowded), { rate: 8, samples: 21 });
  assert.deepEqual(paceFrom(crowded.map((e) => ({ ...e, rate: 2 }))), { rate: 3, samples: 21 });
  assert.deepEqual(paceFrom(crowded.map((e) => ({ ...e, paragraph: 2 }))), { rate: 5, samples: 1 });
  assert.deepEqual(paceFrom(crowded.map((e) => ({ ...e, rate: 30 }))), { rate: 5, samples: 0 });
  assert.deepEqual(
    paceFrom([...crowded.slice(0, 6), ...crowded.map((e) => ({ paragraph: (e.paragraph % 6) + 1, rate: 2 }))]),
    { rate: 7, samples: 6 }
  );
  let seed = 321982;
  const rand = (n) => Math.floor(((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296) * n);
  for (let k = 0; k < 6000; k++) {
    const n = 2 + rand(13);
    const first = rand(4),
      last = 1 + rand(20);
    const generated = makeBook(
      Array.from({ length: n }, (_, i) => ({
        id: String(i),
        text: '字'.repeat(i === n - 1 ? last : 4 + rand(28)),
        paragraph: 1 + Math.floor(i / 3),
        page: 1 + Math.floor(i / 7),
      }))
    );
    let time = 0;
    const frames = Array.from({ length: 1 + rand(12) }, () => {
      const start = time + rand(1400),
        end = start + rand(13800);
      time = end;
      const ids = generated.parts.filter(() => rand(3) > 0).map((p) => p.index);
      return { start, end, runs: runsOf(ids) };
    });
    const pace = { rate: (30 + rand(51)) / 10, samples: 9 };
    const input = { ...gap, pace, left: A('0', first), right: A(String(n - 1), last), frames, span: time + rand(2400) };
    let allocated = 0,
      until = 0;
    const r = inferGap(generated, input, (part, start, ms) => {
      assert.ok(ms > 0 && start >= until);
      assert.ok(frames.some((f) => isVisible(f, part.index) && f.start <= start && f.end >= start + ms));
      allocated += ms;
      until = start + ms;
    });
    assert.equal(allocated, r.ms);
    conserve(r);
    assert.ok(r.ms <= Math.round((r.units * 1000) / pace.rate));
    for (const [id, ms] of Object.entries(r.parts)) {
      const part = generated.lookup.get(id);
      assert.ok(!!part);
      assert.ok(ms <= sum(frames.map((f) => (isVisible(f, part.index) ? f.end - f.start : 0))));
    }
    if (k % 137 === 0) assert.deepEqual(inferGap(generated, input), r);
  }
});

test('Repeated movement and ordinary selection adjustments differ', () => {
  const text = '文'.repeat(400);
  const page = (page = 1, body = text, starts = [0]) => ({
    page,
    text: body,
    spans: starts.map((start) => ({ start })),
  });
  function drag(points, idx = page()) {
    const path = createPath();
    for (const [start, at, p = idx] of points) {
      const end = start + (p.text.codePointAt(start) > 65535 ? 2 : 1);
      path.move([p.page, start, end], at, p);
    }
    return path.finish();
  }
  const first = [
    [0, 0],
    [3, 600],
    [6, 1200],
    [9, 1800],
    [11, 2400],
  ];
  assert.deepEqual(drag([]), { retracted: false, revisits: [] });
  assert.equal(drag(first).sample.rate, 5);
  assert.deepEqual(drag([...first, [11, 7600]]).sample, drag(first).sample);
  assert.equal(drag(first, page(1, text, [0, 8])).sample, undefined);
  assert.notEqual(drag(first, page(2)).sample.paragraph, drag(first).sample.paragraph);
  assert.equal(drag(first, page(1, 'abc中文34...de')).sample, undefined);
  assert.equal(
    drag(
      [
        [0, 0],
        [4, 600],
        [7, 1200],
        [11, 1800],
        [14, 2400],
      ],
      page(1, 'abc中文34...de1234')
    ).sample.rate,
    5
  );
  assert.equal(
    drag([
      [0, 0],
      [25, 40],
      [26, 1200],
      [28, 2300],
      [30, 3600],
    ]).sample,
    undefined
  );
  assert.equal(drag(first.slice(1)).sample, undefined);
  assert.equal(drag([...first, [12, 4901]]).sample, undefined);
  assert.equal(drag([...first, [13, 2500, page(2)]]).sample, undefined);
  assert.equal(drag([...first, [10, 2600], [11, 2800]]).sample, undefined);
  assert.equal(drag(first.map(([i, t]) => [i, t / 2])).sample, undefined);
  assert.equal(drag(first.map(([i, t]) => [i * 3, t])).sample, undefined);

  const back = [
    [5, 2500],
    [7, 2900],
    [9, 3300],
    [13, 4100],
  ];
  const again = drag([...first, ...back]);
  assert.deepEqual(again, { retracted: true, revisits: [[[1, 5, 12]]] });
  assert.deepEqual(drag([...first, ...back, [6, 4200], [9, 4800], [11, 5200]]).revisits, [[[1, 5, 12]], [[1, 6, 12]]]);
  assert.deepEqual(drag([...first, [10, 2550], [11, 2800]]), { retracted: false, revisits: [] });
  assert.deepEqual(drag([...first, [8, 2500], [6, 2600], [4, 2700]]), { retracted: true, revisits: [] });
  assert.deepEqual(drag([...first, [4, 2500], [11, 2550]]).revisits, []);
  assert.deepEqual(drag([[0, 0], [120, 60], [9, 90], ...back]).revisits, []);
  assert.deepEqual(drag([...first, [4, 2500], [4, 3020]]).revisits, [[[1, 4, 5]]]);
  const p2 = page(2);
  assert.deepEqual(
    drag([
      ...first,
      [0, 2500, p2],
      [2, 2900, p2],
      [4, 3300, p2],
      [6, 3400],
      [8, 3800],
      [10, 4200],
      [0, 4300, p2],
      [2, 4700, p2],
      [6, 5500, p2],
    ]).revisits,
    [
      [
        [1, 6, 11],
        [2, 0, 5],
      ],
    ]
  );
  assert.deepEqual(
    drag(
      [
        [0, 0],
        [2, 400],
        [4, 800],
        [6, 1200],
        [8, 1600],
        [2, 1700],
        [4, 2100],
        [6, 2500],
      ],
      page(1, '𠮷'.repeat(6))
    ).revisits,
    [[[1, 2, 8]]]
  );
});

test('Selection edits and later annotations preserve one gesture', () => {
  let i = 0;
  const make = (kind, pass, s, t, extra = {}, book = 'document-a') => [
    [book, 1000 + i++ * 100, 'abc', i],
    { kind, pass, surface: 'detail', ...(s !== null ? { spans: [[1, s, t]] } : {}), ...extra },
  ];
  const items = [
    make('select', 'a', 7, 9),
    make('select', 'a', 7, 14),
    make('after', 'a', null, null, { ms: 800 }),
    make('select', 'a', 7, 10),
    make('annotate', 'a', null, null),
    make('navigate', null, null, null, { unit: 'sentence' }),
    make('advance', 'b', 9, 13, { ms: 510, n: 4, part: 0 }),
    make('advance', 'b', 13, 16, { ms: 420, n: 3, part: 1 }),
    make('wave-rest', 'b', 15, 16, { ms: 1920 }),
    make('frame', null, 8, 40, { ms: 520 }),
    make('drag', 'a', 7, 14, {}, 'math'),
    make('drag', 'c', 7, 10),
    make('advance', 'd', 13, 16, { ms: 720, n: 3, dir: -1, part: 0 }),
    make('advance', 'd', 10, 13, { ms: 620, n: 3, dir: -1, part: 1 }),
  ];
  const r = combine(items);
  assert.equal(r.contacts.length, 5);
  assert.deepEqual(r.contacts[0].spans, [[1, 7, 10]]);
  assert.equal(r.contacts[0].annotated, true);
  assert.deepEqual(r.contacts[1].spans, [[1, 9, 16]]);
  assert.deepEqual(r.contacts[4].spans, [[1, 10, 16]]);
  assert.equal(r.contacts[1].ms, 930);
  assert.equal(r.contacts[1].n, 7);
  assert.deepEqual(r.rests[0].spans, [[1, 7, 14]]);
  assert.equal(r.rests.length, 3);
  assert.equal(r.navigation.length, 1);
  assert.equal(r.regions.length, 0);
});

test('Observed time takes precedence over inferred time', () => {
  const start = +new Date(2026, 11, 1, 23, 59, 59);
  let seq = 0;
  function event(at, kind, ms, spans, extra = {}, book = 'document-a') {
    return [[book, start + at, 'local', ++seq], { kind, surface: 'node', ms, spans, ...extra }];
  }
  const selection = [[1, 0, 5]],
    pass = { pass: 'held' };
  const legacy = [event(0, 'after', 7000, selection, pass), event(0, 'viewport', 7000, selection)];
  assert.deepEqual(daily(legacy), []);
  const entries = [
    event(0, 'drag', 0, selection, pass),
    event(
      100,
      'revisit',
      0,
      [
        [1, 1, 3],
        [1, 3, 4],
      ],
      pass
    ),
    event(150, 'annotate', 0, undefined, pass),
    event(100, 'inferred', 1900, [[1, 5, 15]]),
    event(300, 'tip', 200, [[1, 1, 2]], pass),
    event(900, 'frame', 150, [[1, 15, 16]], { surface: 'detail' }),
    event(1220, 'advance', 200, [[2, 0, 2]], { pass: 'wave', n: 2 }),
    event(1500, 'advance', 80, [[2, 2, 3]], { pass: 'wave', n: 1 }),
    event(1500, 'revisit', 0, [[1, 1, 5]], pass),
    event(1600, 'wave-rest', 280, [[2, 3, 4]]),
    event(1700, 'inferred', 700, [[2, 4, 8]]),
    ...legacy,
  ];
  const shuffled = [...entries].reverse();
  const untouched = structuredClone(shuffled);
  const result = combine(shuffled);
  assert.equal(result.revisits.length, 2);
  assert.equal(result.revisits[0].spans.length, 2);
  assert.equal(result.contacts.length, 2);
  assert.equal(result.contacts[0].annotated, true);
  const days = daily(shuffled);
  assert.deepEqual(shuffled, untouched);
  const plain = totals(days, {}),
    expanded = totals(days, {}, true);
  const withoutHeat = daily(shuffled, false);
  assert.ok(withoutHeat.every(d => d.items.length === 0));
  assert.deepEqual(totals(withoutHeat, {}), { ...plain, items: [] });
  assert.deepEqual(totals(withoutHeat, {}, true), { ...expanded, items: [] });
  assert.deepEqual(plain.parts, { tip: 200, frame: 150, advance: 280, 'wave-rest': 280, inferred: 1390 });
  assert.deepEqual(plain.counts, { drag: 1, select: 0, pen: 0, tip: 1, 'wave-rest': 1, frame: 1 });
  assert.deepEqual(expanded.counts, plain.counts);
  assert.equal(plain.seconds, 0.91);
  assert.equal(expanded.seconds, 2.3);
  assert.deepEqual(expanded.rows, [
    { date: '2026-12-01', seconds: 0.9, count: 1 },
    { date: '2026-12-02', seconds: 1.4, count: 0 },
  ]);
  for (const r of [plain, expanded]) {
    assert.equal(r.revisits, 2);
    assert.equal(r.count, 1);
    assert.equal(r.active, 2);
    assert.ok(!r.items.some((i) => ['viewport', 'revisit', 'after'].includes(i.kind)));
    assert.deepEqual([...project(r.items, false).pages], [[1, [{ start: 0, end: 5, value: 1 }]]]);
    const heat = [...project(r.items, true).pages.values()].flat();
    assert.ok(Math.abs(heat.reduce((n, v) => n + (v.end - v.start) * v.value, 0) - r.seconds) < 1e-8);
  }
  const second = totals(days, { from: '2026-12-02', to: '2026-12-02' }, true);
  assert.equal(second.revisits, 1);
  assert.equal(second.count, 0);
  assert.deepEqual(second.counts, { drag: 0, select: 0, pen: 0, tip: 0, 'wave-rest': 1, frame: 0 });
  assert.equal(second.parts.frame, 50);
  assert.equal(second.parts.inferred, 790);
  assert.equal(second.seconds, 1.4);
  const other = event(100, 'frame', 800, [[1, 8, 11]], {}, 'math');
  assert.equal(totals(daily([...entries, other]), {}, true).parts.inferred, 1390);
  const estimates = entries.filter(([, v]) => v.kind === 'inferred');
  assert.equal(totals(daily(estimates), {}).active, 0);
  assert.equal(totals(daily(estimates), {}, true).count, 0);
  assert.equal(totals(daily(estimates), {}, true).seconds, 2.3);
});

test('Range selection and midnight boundaries preserve heat weights', () => {
  const book = 'a',
    start = +new Date(2026, 10, 1, 23, 59, 59, 500),
    events = [];
  const log = (n, kind, data) => events.push([[book, start + n, 'local', events.length], { kind, ...data }]);
  log(-200, 'drag', { pass: 'x', spans: [[1, 1, 9]] });
  log(-140, 'annotate', { pass: 'x' });
  log(0, 'after', { pass: 'x', ms: 1200 });
  log(3000, 'select', { pass: 'y', spans: [[1, 2, 6]] });
  log(3400, 'select', { pass: 'y', spans: [[1, 2, 4]] });
  log(3500, 'navigate', { unit: 'sentence', delta: 33 });
  log(3600, 'viewport', { ms: 20000 });
  log(4000, 'advance', { pass: 'z', spans: [[1, 3, 5]], ms: 500, n: 2 });
  log(4500, 'advance', { pass: 'z', spans: [[1, 5, 7]], ms: 500, n: 2 });
  log(5000, 'wave-rest', { pass: 'z', spans: [[1, 6, 7]], ms: 260 });
  log(5400, 'frame', {
    spans: [
      [1, 2, 5],
      [2, 0, 2],
    ],
    ms: 500,
  });
  const days = daily(events);
  const all = totals(days, {}, false),
    including = totals(days, {}, true);
  assert.equal(all.seconds, 1.76);
  assert.equal(including.seconds, 1.76);
  assert.equal(all.count, 2);
  assert.deepEqual(all.counts, { drag: 1, select: 1, pen: 0, tip: 0, 'wave-rest': 1, frame: 1 });
  assert.deepEqual(
    including.rows.map((r) => [r.date, r.seconds, r.count]),
    [
      ['2026-11-01', 0, 1],
      ['2026-11-02', 1.76, 1],
    ]
  );
  const count = project(all.items, false);
  assert.deepEqual(
    count.pages.get(1).map((r) => [r.start, r.end, r.value]),
    [
      [1, 2, 1],
      [2, 4, 2],
      [4, 9, 1],
    ]
  );
  const time = project(including.items, true);
  assert.ok(
    Math.abs([...time.pages.values()].flat().reduce((x, s) => x + s.value * (s.end - s.start), 0) - including.seconds) <
      1e-6
  );
  assert.equal(totals(days, { from: '2026-11-01', to: '2026-11-01' }, true).seconds, 0);
  assert.equal(totals(days, { from: '2026-11-03', to: '2026-11-03' }, false).active, 0);
});
