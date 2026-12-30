import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/lib/overview-ruler.ts';
  export * from './src/lib/ruler-design.ts';
  export { appendRulerLinks, indexRulerStacks, rulerWires } from './src/lib/ruler-branches.ts';
  export { bandPaint, readingBand, readingEdge, readingInk, inkProgress } from './src/lib/ruler-gradient.ts';
  export { documentLines, miniatureLines } from './src/lib/ruler-reading.ts';
  export { structureRevision } from './src/lib/structure/model.ts';
  export { canvasRulerTicks, rulerPositions, condensedChapters, rulerStackRoom } from './src/lib/ruler-ports.ts';
  export { rulerGlyph, rulerRail, rulerMapSize, chapterNumbers, rulerStack } from './src/lib/ruler-glyph.ts';
  export * from './src/lib/docx-ruler-data.ts';
  export { setDraftDocxHighlights } from './src/lib/docx-highlight-drafts.ts';
  export { buildIncomingContext, upstreamFingerprint, upstreamParts } from './src/store/context-builder.ts';
` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false });
const { appendRulerLinks, indexRulerStacks, rulerWires, overviewRulerMarks, overviewRulerTicks, isOverviewRulerHandle, resolveRulerHandle, remapOverviewRulerHandle,
  rulerPreset, rulerDesign, rulerPlan, OVERVIEW_RULER_STYLES, withRulerDesign, withRulerPreset, normalizeRulerAppearance, sameRulerDesign, rulerColumns, rulerRail,
  rulerNodeGap, rulerMapSize, normalizeDesign, rulerSelection, rulerStackRoom, rulerStack, miniatureLines,
  bandPaint, readingBand, readingEdge, readingInk, inkProgress, documentLines, structureRevision, rulerPositions, canvasRulerTicks, condensedChapters, rulerGlyph, chapterNumbers, liveDocxRulerData, savedDocxRulerEdges, setDraftDocxHighlights, rulerChapterExcerpt,
  buildIncomingContext, upstreamFingerprint, upstreamParts } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const base = { question: '', response: '', attachments: [], highlights: [] };
const instruction = '## Instruction\n\nKeep this chapter.';
const original = { ...base, question: '# Original\n\nRead this.\n\n' + instruction, responseIndex: 0 };
const split = { ...original, agentActivities: [[{ id: 'manual', kind: 'user', status: 'completed', text: instruction }]],
  highlights: [{ id: 'instruction', text: 'Keep this', source: 'question', guidanceId: 'activity:manual' }] };
const originalChapters = overviewRulerMarks(original);
const splitMarks = overviewRulerMarks(split);
assert.deepEqual(splitMarks.filter(mark => mark.chapter).map(m => m.id), originalChapters.map(m => m.id));
assert.equal(rulerChapterExcerpt(split, originalChapters[1].id), instruction);
assert.equal(splitMarks.at(-1).guidanceId, 'activity:manual');
const mark = { id: 'id/含%20', text: 'read here' };
const passage = 'read **here** and [there](https://example.org/a/long/url)\n\n```txt\nread here\n```\n\nread here';
const answer = { ...base, response: passage, highlights: [mark] };
const repeat = overviewRulerMarks(answer);
assert.equal(repeat.length, 2, 'A prose mark does not include matching code');
assert.deepEqual(repeat.map(item => item.occurrence), [0, 2]);
const codeMark = { ...mark, id: 'code', codeBlock: true };
const withCode = overviewRulerMarks({ ...answer, highlights: [mark, codeMark] });
assert.deepEqual(withCode.map(item => item.occurrence), [0, 1, 2]);
assert.deepEqual(withCode.map(item => item.id), [repeat[0].id, 'ruler/text//code/0', repeat[1].id]);
assert.ok(repeat[1].id.endsWith('/1'), 'The old wire still addresses the last prose occurrence');
assert.deepEqual(overviewRulerMarks({ ...answer, highlights: [codeMark], attachments: [
  { id: 'same-code', type: 'text/markdown', content: passage },
] }).map(item => item.id), ['ruler/text//code/0'], 'A marked code passage belongs to the answer');
assert.notEqual(repeat[0].id, repeat[1].id);
const fallbackTicks = overviewRulerTicks(repeat, 100);
const measuredTicks = overviewRulerTicks(repeat, 100, new Map([[repeat[1].id, 0]]));
assert.equal(measuredTicks[0].mark, repeat[1], 'Measuring layout preserves the passage identity and source fraction');
assert.equal(measuredTicks[0].top, 0, 'A measured zero is a valid track position');
assert.equal(measuredTicks[1].top, 14, 'The next mark clears the first without leaving the common axis');
assert.equal(fallbackTicks[0].top, repeat[0].fraction * 100, 'An isolated mark keeps its exact source position');
const crowded = Array.from({ length: 5 }, (_, id) => ({ ...repeat[0], id: String(id), fraction: .5 }));
const packed = overviewRulerTicks(crowded, 20);
assert.deepEqual(packed.map(tick => tick.top), [0, 5, 10, 15, 20], 'A short track keeps every port in reading order');
assert.deepEqual(packed.map(tick => tick.mark.id), crowded.map(mark => mark.id));
assert.ok(packed.every(tick => tick.left === 0 && tick.width === 20), 'Crowding never creates an extra column');
assert.equal(overviewRulerTicks(repeat, 100), fallbackTicks, 'Screen coordinates never enter the source geometry cache');
const sharedRow = [{ ...crowded[0], chapter: { kind: 'chapter' } }, crowded[1]];
for (const style of ['number-line', 'number', 'single-gradient', 'dual-track', 'minimap', 'marginalia']) {
  const ticks = canvasRulerTicks(sharedRow, 100, style);
  assert.equal(ticks.length, 1, style);
  assert.equal(ticks[0].top, 50);
  assert.deepEqual(ticks[0].members, sharedRow);
  assert.equal(canvasRulerTicks(sharedRow, 100, style), ticks);
}
const measuredStack = canvasRulerTicks(sharedRow, 100, 'dual-track', new Map([['0', 12], ['1', 11]]));
assert.deepEqual(measuredStack[0].members.map(m => m.id), ['1', '0'], 'Use the original measured order before packing lanes');
assert.equal(measuredStack[0].mark.id, '0', 'The chapter still owns its number');
const spaced = canvasRulerTicks(sharedRow, 100, 'dual-track', new Map([['0', 12], ['1', 45]]));
assert.deepEqual(spaced.map(tick => tick.top), [12, 45]);
const sameSource = new Map([['paper', indexRulerStacks(measuredStack)]]);
const links = ['0', '1', '2', '1'].map((sourceHandle, i) => ({
  id: 'wire-' + i, source: 'paper', target: i === 3 ? 'other' : 'answer', sourceHandle,
}));
const view = rulerWires(links, sameSource);
assert.deepEqual(view.edges.map(e => e.id), ['wire-0', 'wire-2', 'wire-3']);
assert.deepEqual(view.groups.get('wire-0'), ['wire-0','wire-1']);
assert.equal(links.length, 4, 'Combining wires must preserve all source references');
const sharedStacks = new Map([...sameSource, ['copy', sameSource.get('paper')]]);
const anotherSource = { ...links[0], source: 'copy', id: 'copy-wire' };
assert.equal(rulerWires([...links, anotherSource], sharedStacks).edges.at(-1), anotherSource);
assert.deepEqual(appendRulerLinks([links[0], links[2], links[3]], [links[1]], ['1', '0']),
  [links[1], links[2], links[3], links[0]], 'An earlier addition only reorders the matching stack and target');
assert.equal(rulerWires(links, new Map([['paper', indexRulerStacks(spaced)]])).edges, links);
const pref = normalizeRulerAppearance({ style: 'dual-track', trackWidth: 9 });
assert.deepEqual(pref, { style: 'dual-track', trackWidth: 9 });
assert.equal(rulerDesign(pref).width, 9, 'An explicitly saved legacy width still renders');
assert.equal(rulerSelection(pref).builtin, undefined, 'A user width is not the six-unit preset');
assert.equal(rulerDesign(withRulerPreset(pref, 'dual-track')).width, 6);
const custom = withRulerDesign(withRulerPreset(pref, 'number'), { reading: true, lines: true, width: 17, lanes: 'separate' });
const restored = normalizeRulerAppearance({ ...custom, saved: [{ name: 'Book', params: custom.design }] });
assert.ok(sameRulerDesign(custom.design, restored.saved[0].params));
assert.equal(withRulerPreset(restored, 'single-gradient').design, undefined);
assert.equal(withRulerPreset(restored, 'minimap').saved.length, 1);
assert.equal(rulerColumns(custom.design).length, 2);
const retired = normalizeRulerAppearance({ style: 'number', design: { lanes: 'triple' } });
assert.equal(rulerColumns(retired.design).length, 1);
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, message + ': ' + a + ' vs ' + b);
near(rulerGlyph('number', 'chapter', 9, 2, custom.design).end, 24, 'Number-only outlet');
assert.equal(rulerGlyph('number', 'chapter', 9, 2, { ...custom.design, nodeGap: 8, numberSize: 12 }).end, 24.75);
assert.ok(rulerGlyph('number', 'section', 9, 2, custom.design).end < rulerColumns(custom.design)[1].left);
const styles = ['number-line', 'number', 'dual-track', 'single-gradient', 'minimap', 'marginalia'];
assert.deepEqual(new Set(OVERVIEW_RULER_STYLES), new Set(styles));
const plans = new Set(styles.map(key => JSON.stringify(rulerPlan(rulerPreset(key)))));
assert.equal(plans.size, styles.length, 'Every preset has a distinct effective set of rules');
const originalAppearance = withRulerPreset(pref, 'number-line');
const retuned = withRulerDesign(originalAppearance, { reading: true, method: 'slant', power: 55 });
assert.ok(retuned.design);
const paused = withRulerDesign(retuned, { reading: false });
assert.ok(sameRulerDesign(rulerDesign(paused), rulerPreset('number-line')));
assert.deepEqual(withRulerDesign(paused, { reading: true }).design, retuned.design,
  'Disabling a layer keeps its settings until the user selects a preset again');
const legacy = normalizeRulerAppearance({ style: 'number', trackWidth: 6, design: { solid: true, reading: true } });
assert.deepEqual(rulerDesign(legacy), { ...rulerPreset('number'), solid: true, reading: true },
  'Existing user combinations gain the new defaults without changing their active layers');
for (const fillRange of [false, true]) {
  for (const trackContent of [false, true]) {
    const params = { ...rulerPreset('single-gradient'), fillRange, trackContent };
    const draft = withRulerDesign(withRulerPreset(originalAppearance, 'single-gradient'), { fillRange, trackContent });
    const saved = normalizeRulerAppearance({ ...draft, saved: [{ name: 'Track', params }] });
    assert.deepEqual(rulerDesign(saved), params);
    assert.deepEqual(saved.saved[0].params, params);
    assert.equal(rulerPlan(params).distribution.fill, fillRange);
    assert.equal(rulerPlan(params).layout.trackContent, trackContent);
  }
}
assert.equal(legacy.design.trackContent, false, 'Older preferences keep full-length rails');
const mixedDesign = { ...rulerPreset('marginalia'), section: 'long', lines: true, step: 6 };
for (const summary of ['none', 'coverage', 'count']) {
  const params = { ...mixedDesign, summary, previous: true, scale: 'chapter' };
  const migrated = normalizeRulerAppearance({ style: 'marginalia', design: params, saved: [{ name: 'Mixed', params }] });
  assert.deepEqual(migrated.design, mixedDesign);
  assert.deepEqual(migrated.saved[0].params, mixedDesign);
}
const single = rulerPreset('single-gradient');
assert.deepEqual(normalizeDesign({}), rulerPreset('number-line'));
assert.deepEqual(normalizeRulerAppearance({ saved: [{ name: 'Old', params: { nodeGap: 12 } }] }).saved[0].params,
  { ...rulerPreset('number-line'), nodeGap: 12 }, 'Legacy partial combinations retain their original layers');
assert.deepEqual(single, { ...rulerPreset('number-line'), reading: true, lines: true, step: 3,
  fillRange: false, trackContent: false, maxLength: 96, tail: 30, bandTop: 32, bandBottom: 72, inkStart: 29, inkEnd: 58 });
const previousBand = normalizeRulerAppearance({ style: 'reading' });
assert.deepEqual(previousBand.design, { ...rulerPreset('number-line'), mark: 'ticks', reading: true, solid: true });
const indexed = normalizeRulerAppearance({ style: 'highlight-index' }).design;
assert.ok(indexed.point && indexed.lanes === 'separate' && indexed.mark === 'ticks');
assert.deepEqual(canvasRulerTicks(sharedRow, 100, 'number-line', undefined, indexed)[0].members, sharedRow);
const layered = Array.from({ length: 100 }, (_, i) => ({
  ...crowded[0], id: 'layer-' + i, page: 2, attachmentId: 'pdf', pdfRect: [.1, .2, .1, .1],
}));
const stacked = canvasRulerTicks(layered, 100, 'number-line', undefined, indexed);
assert.equal(stacked.length, 1);
assert.deepEqual(stacked[0].members.map(m => m.id), layered.map(m => m.id));
const coincident = [
  { top: 20, mark: { chapter: { kind: 'chapter' } } },
  { top: 20, mark: {} },
  { top: 26, mark: { chapter: { kind: 'section' } } },
];
assert.equal(rulerStackRoom(coincident, 0, indexed), 6, 'A highlight in another lane never compresses the heading');
assert.equal(rulerStackRoom(coincident, 1, indexed), Infinity);
assert.equal(rulerStackRoom(coincident, 2, indexed), 6);
const miniRows = Array.from({ length: 11 }, (_, i) => ({ top: 10 + 2 * i, length: .6 }));
const miniPlan = rulerPreset('minimap');
const miniStack = rulerStack(miniPlan, rulerRail(miniPlan).glyphs.chapter, 'chapter', 5, 14, 1);
const drawRows = stack => miniatureLines(miniRows, [{ top: 20, kind: 'chapter', stack }], 2, 40, false).map(line => line.top);
assert.deepEqual(drawRows(undefined), [10, 12, 14, 16, 24, 26, 28, 30], 'Keep ordinary tick clearance');
assert.deepEqual(drawRows(miniStack), [10, 12, 28, 30], 'Background strokes cannot be mistaken for stack members');
for (const style of styles) {
  const seed = withRulerPreset(pref, style);
  const design = rulerDesign(seed);
  const rail = rulerRail(design, 3);
  assert.deepEqual(rail.columns, rulerColumns(design, 3));
  for (const kind of ['chapter', 'section', 'highlight']) {
    const glyph = rulerGlyph(style, kind, 9, 3, design);
    assert.ok(rail.outer >= glyph.end);
    for (const count of [2, 3, 4, 5, 2048]) {
      for (const scale of [1, 1.5, 3]) {
        const { rows, pitch, height, width } = rulerStack(design, glyph, kind, count, 7, scale);
        assert.equal(rows, Math.min(count, 5));
        assert.ok(height > 0 && pitch > height && (rows - 1) * pitch + height < 7);
        if (kind === 'chapter' && design.mark === 'number') {
          assert.ok(width + scale < 4 * scale, 'Ticks fit in the gutter next to the digits');
        } else if (kind === 'highlight' && design.point) assert.equal(width, height);
        else assert.equal(width, glyph.width * scale);
      }
    }
  }
  const draft = withRulerDesign(seed, mixedDesign);
  assert.deepEqual(rulerPlan(rulerDesign(draft)), rulerPlan(mixedDesign), 'Entry preset does not affect the combined design');
  assert.deepEqual(normalizeRulerAppearance({ ...draft, saved: [{ name: 'Mixed', params: mixedDesign }] }).saved[0].params, mixedDesign);
  const recovered = withRulerDesign(draft, rulerPreset('marginalia'));
  assert.equal(recovered.style, 'marginalia');
  assert.equal(recovered.design, undefined);
}
assert.equal(rulerPlan(mixedDesign).chapter.number, true);
assert.equal(rulerPlan(mixedDesign).chapter.span, true);
assert.deepEqual(rulerPlan(mixedDesign).highlight, { point: false });
assert.ok(sameRulerDesign(mixedDesign, { ...mixedDesign, scale: 'chapter' }));
const shortSection = rulerGlyph('number', 'section', 9, 2, { ...mixedDesign, section: 'short' });
const longSection = rulerGlyph('number', 'section', 9, 2, mixedDesign);
const pointSection = rulerGlyph('number', 'section', 9, 2, { ...mixedDesign, section: 'point' });
assert.ok(longSection.width > shortSection.width);
assert.equal(pointSection.height, pointSection.width);
assert.equal(longSection.end, shortSection.end, 'Changing the length of a right-aligned section preserves its outlet');
console.log('PASS six distinct presets, inactive controls, legacy drafts and independent composition');
const defaults = {
  nodeGap: 10, numberSize: 8, chapterLength: 45, chapterWeight: 35, sectionLength: 60,
  sectionWeight: 60, highlightLength: 100, highlightWeight: 60, mapWidth: 65, mapWeight: 50,
};
const changed = {
  nodeGap: 6, numberSize: 10, chapterLength: 50, chapterWeight: 55, sectionLength: 65,
  sectionWeight: 65, highlightLength: 70, highlightWeight: 75, mapWidth: 80, mapWeight: 85,
};
for (const style of styles) {
  const design = rulerPreset(style);
  const gap = defaults.nodeGap;
  const rail = rulerRail(design);
  assert.equal(rulerNodeGap(design), gap, style + ' node gap');
  for (const [key, value] of Object.entries(defaults)) {
    assert.equal(design[key], value, style + ' default ' + key);
    assert.equal(normalizeDesign({}, design)[key], value, style + ' missing ' + key);
  }
  assert.ok(sameRulerDesign(design, { ...design, ...defaults }));
  for (const nodeGap of [0, 2, 32]) {
    const shifted = { ...design, nodeGap };
    const delta = nodeGap - gap;
    const moved = rulerRail(shifted);
    assert.equal(rulerPlan(shifted).layout.gap, nodeGap);
    near(moved.outer - rail.outer, delta, style + ' outer edge');
    moved.columns.forEach((lane, i) => {
      near(lane.left - rail.columns[i].left, delta, style + ' lane ' + i);
      assert.equal(lane.width, rail.columns[i].width);
    });
    for (const kind of ['chapter', 'section', 'highlight']) {
      const before = rulerGlyph(style, kind);
      const after = rulerGlyph(style, kind, 6, 2, shifted);
      near(after.end - before.end, delta, style + ' ' + kind + ' outlet');
      near(after.left + after.width, after.end, style + ' painted endpoint');
      if (before.labelX !== undefined) near(after.labelX - before.labelX, delta, style + ' label');
      assert.equal(after.width, before.width);
      assert.equal(after.height, before.height);
    }
  }
  const draft = withRulerDesign(withRulerPreset(pref, style), changed);
  const roundTrip = normalizeRulerAppearance(JSON.parse(JSON.stringify({ ...draft, saved: [{ name: style, params: draft.design }] })));
  assert.deepEqual(roundTrip.design, { ...rulerPreset(style), ...changed });
  assert.deepEqual(roundTrip.saved[0].params, roundTrip.design);
  const named = normalizeRulerAppearance({ ...roundTrip, savedName: style });
  const adjusted = withRulerDesign(named, { nodeGap: 21 });
  assert.equal(rulerSelection(named).name, style);
  assert.equal(rulerSelection(adjusted).name, undefined);
  assert.deepEqual(adjusted.saved[0].params, roundTrip.design);
  assert.deepEqual(rulerDesign(withRulerPreset(adjusted, style)), design);
}
const full = { ...rulerPreset('number-line'), lines: true };
assert.equal(rulerNodeGap(full), defaults.nodeGap);
const dimensions = design => {
  const glyph = kind => rulerGlyph('number-line', kind, 6, 2, design);
  const map = rulerMapSize(design, rulerColumns(design)[0].width);
  return {
    nodeGap: rulerColumns(design)[0].left, numberSize: glyph('chapter').labelX - rulerNodeGap(design),
    chapterLength: glyph('chapter').width, chapterWeight: glyph('chapter').height,
    sectionLength: glyph('section').width, sectionWeight: glyph('section').height,
    highlightLength: glyph('highlight').width, highlightWeight: glyph('highlight').height,
    mapWidth: map.length, mapWeight: map.weight,
  };
};
// The reference artwork still uses a 17-unit number column at 12 px and unscaled strokes at 100%.
const painted = dimensions(full);
const reference = {
  numberSize: 17 / 2, chapterLength: 12, chapterWeight: 1.6, sectionLength: 9, sectionWeight: 1.2,
  highlightLength: 15, highlightWeight: 2.6, mapWidth: rulerColumns(full)[0].width - 6, mapWeight: 1.35,
};
for (const [key, size] of Object.entries(reference)) {
  near(painted[key], size * defaults[key] / (key === 'numberSize' ? 12 : 100), key + ' default geometry');
}
for (const [key, value] of Object.entries(changed)) {
  const adjusted = { ...full, [key]: value };
  assert.ok(!sameRulerDesign(full, adjusted), key + ' is active');
  near(dimensions(adjusted)[key] / painted[key], value / defaults[key], key);
  const [min, max] = { nodeGap: [0, 32], numberSize: [5, 16], mapWidth: [10, 120] }[key] ?? [10, 130];
  assert.equal(normalizeDesign({ [key]: -10 })[key], min);
  assert.equal(normalizeDesign({ [key]: 500 })[key], max);
  near(dimensions({ ...full, [key]: min })[key] / painted[key], min / defaults[key], key + ' minimum');
}
const tiny = { ...rulerPreset('single-gradient'), nodeGap: 0, numberSize: 5, step: 2,
  chapterLength: 10, chapterWeight: 10, sectionLength: 10, sectionWeight: 10,
  highlightLength: 10, highlightWeight: 10, mapWidth: 10, mapWeight: 10 };
const tinyCopy = normalizeRulerAppearance({ design: tiny, saved: [{ name: 'Small', params: tiny }] });
assert.deepEqual(tinyCopy.design, tiny);
assert.deepEqual(tinyCopy.saved[0].params, tiny);
assert.equal(rulerMapSize(tiny, 10).weight, .1);
const narrow = rulerRail({ ...tiny, mark: 'ticks', width: 4, point: true, section: 'point',
  sectionWeight: 130, highlightWeight: 130 });
for (const glyph of [narrow.glyphs.section, narrow.glyphs.highlight]) {
  assert.ok(glyph.end >= glyph.height, 'Dots fit outside the node even if the linked line is shorter');
}
for (const style of styles) {
  const tight = { ...rulerPreset(style), nodeGap: 0, numberSize: 5, width: 4,
    chapterLength: 130, sectionLength: 130, highlightLength: 130 };
  for (const glyph of Object.values(rulerRail(tight).glyphs)) {
    assert.ok(glyph.left >= 0, style + ' wide marks stay outside the node with no gap');
    near(glyph.left + glyph.width, glyph.end, style + ' wide mark outlet');
  }
}
for (const [design, inactive] of [
  [rulerPreset('number'), { chapterLength: 50, chapterWeight: 55 }],
  [rulerPreset('dual-track'), { numberSize: 10 }],
  [rulerPreset('number-line'), { mapWidth: 80, mapWeight: 85 }],
  [{ ...full, section: 'point' }, { sectionLength: 65 }],
]) assert.ok(sameRulerDesign(design, { ...design, ...inactive }), 'Hidden size controls cannot change the active design');
console.log('PASS ten size controls, saved combinations and anchor offsets across all six presets');
const addresses = [0, .5, 1].map((fraction, i) => ({ ...sharedRow[0], id: 'addr' + i, fraction }));
const coords = new Map([['addr0', 215], ['addr1', 376], ['addr2', 548]]);
const light = rulerPreset('single-gradient');
const bounds = rulerPositions(addresses, 900, 'single-gradient', coords, light);
assert.deepEqual([bounds.from, bounds.to], [208, 555]);
for (const raw of [null, {}, { style: 'unknown' }]) {
  const startup = normalizeRulerAppearance(raw);
  assert.deepEqual(startup, { style: 'number-line', trackWidth: 6 });
  assert.equal(rulerPlan(rulerDesign(startup)).progress, undefined);
  assert.equal(rulerSelection(startup).builtin, 'number-line');
}
assert.deepEqual(rulerDesign(normalizeRulerAppearance({ style: 'single-gradient' })), single,
  'An explicit gradient preference survives the change of default');
const plainMargin = withRulerDesign(normalizeRulerAppearance({ style: 'marginalia' }), { reading: false });
assert.deepEqual(rulerDesign(normalizeRulerAppearance(plainMargin)), { ...rulerPreset('marginalia'), reading: false },
  'Hiding the band preserves the chapter spans and separate highlight lane');
const storedBand = { ...light, maxLength: 72, tail: 48, power: 78, inkStart: 63, inkEnd: 89 };
assert.deepEqual(normalizeRulerAppearance({ style: 'single-gradient', design: storedBand }).design, storedBand);
assert.deepEqual(normalizeDesign({ inkStart: 65 }).inkEnd, 75);
const gradient = readingBand(light, 900, bounds, 3);
assert.ok(gradient.at(0) < bounds.from && gradient.at(1) + gradient.length > bounds.to, 'Tails extend beyond the occupied range');
const filled = rulerPositions(addresses, 900, 'single-gradient', coords, { ...light, fillRange: true });
assert.deepEqual([filled.from, filled.to], [0, 900]);
assert.deepEqual(filled.ticks.map(t => t.mark.id), addresses.map(m => m.id));
const short = readingBand({ ...light, tail: 0 }, 900, bounds, 3);
assert.ok(gradient.length > short.length);
for (const f of [0, .2, .5, .8, 1]) {
  assert.ok(Math.abs(gradient.at(f) + gradient.length / 2 - short.at(f) - short.length / 2) < 1e-6);
}
assert.equal(gradient.depth(.5), 1);
const lightTones = [[50,120,201], [20,127,118], [92,113,137]];
const lightInk = [[18,62,118], [16,78,72], [35,57,79]];
const edgeTones = [[126,197,255], [194,178,255], [193,196,199]];
const nearTones = [[97,159,234], [157,139,227], [151,157,164]];
const farTones = [[64,123,208], [119,96,198], [117,128,140]];
for (const gap of [0, 1, 2, 3, 10]) {
  const edge = readingEdge(gap);
  assert.equal(edge.inset, Math.min(gap, 3));
  assert.equal(edge.width, Math.min(gap, 2));
}
const luminance = rgb => rgb.reduce((sum, channel, i) => {
  const s = channel / 255;
  return sum + [.2126, .7152, .0722][i] * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
}, 0);
for (const solid of [false, true]) for (const tone of [0, 1, 2]) for (const power of [25, 80, 100]) {
  const design = { ...light, tone, power, solid };
  const band = readingBand(design, 900, bounds, 3);
  assert.equal(band.at(.4), gradient.at(.4));
  assert.equal(band.mask, gradient.mask, 'Tone and strength do not move the fades');
  for (const dark of [false, true]) {
    const paper = dark ? solid ? [51,66,86] : [23,27,34] : solid ? [226,232,239] : [244,245,247];
    const paint = bandPaint(dark ? band.dark : band.light, 2);
    const stops = paint.match(/rgb\([^)]+\)/g).map(stop => stop.match(/[\d.]+/g).map(Number));
    assert.deepEqual(stops.map(stop => stop.slice(0, 3)), dark
      ? [edgeTones[tone], nearTones[tone], farTones[tone]] : Array(3).fill(lightTones[tone]));
    assert.match(paint, /0 2px, rgb\([^)]+\) 2px/);
    if (power === 80) assert.deepEqual(stops.map(stop => Math.round(stop[3] * 255)), dark ? [255, 102, 54] : [255, 56, 23]);
    assert.equal(readingInk(design, 0, dark), '');
    assert.match(readingInk(design, .45, dark), /color-mix\(in srgb, var\(--ruler-base-ink\)/);
    const rgb = readingInk(design, 1, dark).match(/\d+/g).map(Number);
    assert.deepEqual(rgb, dark ? [236, 237, 255] : lightInk[tone]);
    for (const stop of stops.slice(1)) {
      const fill = paper.map((channel, i) => channel + (stop[i] - channel) * stop[3]);
      const ratio = (luminance(rgb) + .05) / (luminance(fill) + .05);
      assert.ok((dark ? ratio : 1 / ratio) >= 4.5, 'Read marks over either end of the wash');
    }
  }
  const diagonal = normalizeDesign({ ...design, method: 'slant' });
  assert.equal(inkProgress(diagonal, 0), 0);
  assert.equal(inkProgress(diagonal, 1), 1);
}
const tunedCurves = { ...light, bandTop: 18, bandBottom: 57, inkStart: 19, inkEnd: 64 };
assert.equal(inkProgress(light, .29), 0);
near(inkProgress(light, .58), 1, 'End of single-track ink transition');
assert.ok(inkProgress(tunedCurves, .26) > 0);
assert.equal(inkProgress(tunedCurves, .64), 1);
assert.ok(inkProgress(tunedCurves, .52) > inkProgress(rulerPreset('number-line'), .52));
assert.deepEqual(normalizeRulerAppearance({ style: 'single-gradient', design: tunedCurves }).design, tunedCurves);
assert.deepEqual(normalizeRulerAppearance({ saved: [{ name: 'Test', params: tunedCurves }] }).saved[0].params, tunedCurves);
const oldNarrow = normalizeDesign({ method: 'complement' });
assert.deepEqual([oldNarrow.bandTop, oldNarrow.bandBottom, oldNarrow.inkStart, oldNarrow.inkEnd], [35, 70, 45, 79]);
const limits = normalizeDesign({ bandTop: 92, bandBottom: -6, inkStart: 87, inkEnd: 17 });
assert.deepEqual([limits.bandTop, limits.bandBottom, limits.inkStart, limits.inkEnd], [46, 54, 65, 75]);
assert.ok(sameRulerDesign({ ...light, reading: false }, { ...tunedCurves, reading: false }));
assert.ok(!sameRulerDesign(light, tunedCurves));
for (const method of ['luminance', 'complement', 'slant']) {
  for (const [pages, visible] of [[0, 1], [530, 1 / 530]]) {
    const originalBand = readingBand({ ...light, method }, 900, bounds, 3, pages, visible);
    const next = readingBand({ ...tunedCurves, method }, 900, bounds, 3, pages, visible);
    assert.equal(originalBand.length, next.length);
    assert.deepEqual(originalBand.light, next.light, 'Changing the curve preserves the palette');
    assert.notEqual(originalBand.mask, next.mask);
    for (const f of [0, .1, .3, .7, 1]) assert.equal(originalBand.at(f), next.at(f));
    for (const [bandTop, bandBottom] of [[12, 54], [46, 54], [46, 88], [12, 88]]) {
      const curve = readingBand({ ...tunedCurves, method, bandTop, bandBottom }, 900, bounds, 3, pages, visible);
      for (let i = 0; i <= 200; i++) {
        const x = i / 400, y = curve.depth(x), z = curve.depth(1 - x);
        assert.ok(y >= 0 && y <= 1 && z >= 0 && z <= 1);
        assert.ok(y >= curve.depth(x - .0025) - 1e-9 && z >= curve.depth(1 - x + .0025) - 1e-9);
      }
    }
  }
}
console.log('PASS both functions, bounds, saved values, adaptive profiles and fixed positions');
const book = readingBand(light, 900, bounds, 3, 530, 1 / 530);
assert.ok(book.length < gradient.length);
assert.ok(Math.abs(book.at(.5) + book.length / 2 - 376) < .01, 'Long documents pass through the packed chapter marks');
const bookFile = { id: 'long', type: 'application/pdf', name: 'book.pdf', numPages: 530, extractedText: 'Text' };
bookFile.readingStructure = { version: 1, revision: structureRevision(bookFile), body: 'Text', sections: [],
  lines: [{ start: 0, page: 265, y: .5, left: .2, right: .7 }] };
const projected = documentLines(bookFile, 1060);
assert.equal(projected[0].top, 529);
assert.ok(Math.abs(projected[0].length - .5) < .001);
console.log('PASS custom designs, occupied range, capped band, feathering and 530-page projection');
const many = Array.from({ length: 101 }, (_, id) => ({ ...sharedRow[0], id: String(id) }));
const numbers = chapterNumbers(many);
assert.deepEqual([numbers.get('0'), numbers.get('99')], ['01', '100']);
const dense = canvasRulerTicks(many, 241, 'number-line'), condensed = condensedChapters(dense);
assert.equal(dense.length, 101, 'Overlapping numbers must not merge or remove any ports');
const labels = dense.filter(tick => !condensed.has(tick.mark.id));
assert.equal(labels[0].mark.id, '0');
assert.equal(labels.at(-1).mark.id, '100');
assert.ok(labels.every((tick, i) => i === 0 || tick.top - labels[i - 1].top >= 14));
assert.equal(condensedChapters(canvasRulerTicks(many, 1500, 'number')).size, 0);
assert.equal(rulerGlyph('number-line', 'chapter', 6, 3).end, rulerGlyph('number-line', 'highlight', 6, 3).end);
assert.ok(repeat[0].fraction < .2 && repeat[1].fraction > .8);
assert.equal(overviewRulerMarks(answer), repeat, 'Canvas geometry can reuse the marks by data identity');
assert.equal(overviewRulerMarks({ ...answer, response: 'no matching text' }).length, 0);
const remapped = remapOverviewRulerHandle(repeat[1].id, new Map(), new Map([[mark.id, 'copy']]));
assert.equal(remapped, overviewRulerMarks({ ...answer, highlights: [{ ...mark, id: 'copy' }] })[1].id);
assert.ok(repeat.every(item => isOverviewRulerHandle(item.id)));
assert.equal(isOverviewRulerHandle('source-right'), false);

const prompt = { ...mark, id: 'instruction', source: 'question' };
const conversation = { ...answer, question: 'read here', attachments: [], highlights: [prompt, mark] };
const scoped = overviewRulerMarks(conversation);
assert.deepEqual(scoped.map(item => [item.source, item.occurrence]), [['question', 0], [undefined, 0], [undefined, 2]]);
assert.deepEqual(scoped.slice(1).map(item => item.id), repeat.map(item => item.id), 'Existing response wires keep their handles');
const [questionOnly, ...leaked] = overviewRulerMarks({ ...conversation, highlights: [prompt], attachments: [
  { id: 'also-read-here', type: 'text/plain', content: 'read here' },
] });
assert.equal(questionOnly.id, scoped[0].id);
assert.deepEqual(leaked, [], 'Question highlights do not produce answer or attachment ticks');

const shortQuestion = 'Which observations changed?';
const longAnswer = ['Early observation.', 'Unchanged reading. '.repeat(180), 'Final observation.'].join('\n\n');
const questionAndAnswer = { ...base, question: shortQuestion, response: longAnswer,
  highlights: [{ id: 'early', text: 'Early observation.' }, { id: 'late', text: 'Final observation.' }] };
const bodyTicks = overviewRulerMarks(questionAndAnswer);
assert.ok(bodyTicks[0].fraction < .03 && bodyTicks[1].fraction > .97);
const questionHighlight = { id: 'whole-question', text: shortQuestion, source: 'question' };
const withQuestionMark = overviewRulerMarks({ ...questionAndAnswer, highlights: [questionHighlight, ...questionAndAnswer.highlights] });
assert.ok(withQuestionMark[0].fraction < bodyTicks[0].fraction);
assert.deepEqual(withQuestionMark.slice(1), bodyTicks, 'Highlighting the question leaves the answer coordinates stable');
const attachments = Array.from({ length: 8 }, (_, i) => ({ id: 'attachment-' + i, type: 'text/plain', content: 'Attached note.' }));
assert.deepEqual(overviewRulerMarks({ ...questionAndAnswer, attachments }), bodyTicks, 'Attached files do not shorten the answer ruler');
const mixed = overviewRulerMarks({ ...questionAndAnswer, attachments, highlights: [
  ...questionAndAnswer.highlights, { id: 'file-highlight', attachmentId: attachments[0].id, text: 'Attached note.' },
] });
assert.deepEqual(mixed.filter(item => !item.attachmentId), bodyTicks);
assert.equal(mixed.find(item => item.attachmentId)?.id, 'ruler/text/attachment-0/file-highlight/0');
const overlapping = { ...answer, attachments: [{ id: 'f', type: 'text/plain', content: 'read here. read here.' }] };
assert.deepEqual(overviewRulerMarks(overlapping), repeat, 'Matching attachment text cannot duplicate an answer tick');
const alias = repeat[1].id.replace('text//', 'text/f/');
assert.equal(resolveRulerHandle(overlapping, alias), repeat[1].id, 'Old wires follow the same occurrence of their answer highlight');
assert.equal(resolveRulerHandle(overlapping, alias.slice(0, -1) + '9'), repeat[0].id);
assert.equal(resolveRulerHandle(overlapping, alias.replace('text/f/', 'text/missing/')), undefined);
const remarked = { ...overlapping, highlights: [mark, { ...mark, id: 'chosen-file', attachmentId: 'f' }] };
assert.deepEqual(overviewRulerMarks(remarked).filter(mark => mark.attachmentId).map(mark => mark.id),
  ['ruler/text/f/chosen-file/0', 'ruler/text/f/chosen-file/1'], 'The same passage can be marked independently in the file');
assert.equal(overviewRulerMarks({ ...overlapping, response: 'different answer' }).filter(mark => mark.attachmentId === 'f').length, 2,
  'Legacy attachment-only passages retain their original file handles');
const longPrompt = 'Context. '.repeat(180) + 'Question ends.';
const [lateQuestion, earlyAnswer] = overviewRulerMarks({ ...base, question: longPrompt, response: 'Yes!',
  highlights: [{ id: 'q', source: 'question', text: 'Question ends.' }, { id: 'a', text: 'Yes!' }] });
assert.ok(lateQuestion.fraction > .97 && lateQuestion.fraction < earlyAnswer.fraction);

const same = { ...base, stepKind: 'file', attachments: [
  { id: 'file:/1', type: 'text/plain', content: 'read here' },
  { id: 'file:/2', type: 'text/plain', content: 'read here' },
], highlights: [mark] };
assert.deepEqual(overviewRulerMarks(same).map(item => item.fraction), [.25, .75]);
assert.deepEqual(overviewRulerMarks({ ...same, highlights: [{ ...mark, attachmentId: 'file:/2' }] })
  .map(item => item.attachmentId), ['file:/2']);
assert.ok(overviewRulerMarks({ ...base, stepKind: 'markdown', question: passage, highlights: [mark] }).length === 2);

const rect = { id: 'area', page: 2, rects: [[.1, .2, .6, .2]], color: '#acb123', text: '' };
const pdf = { id: 'pdf:/1', type: 'application/pdf', numPages: 4, pdfAnnotations: [
  rect,
  { ...rect, id: 'pin', kind: 'note' },
  { ...rect, id: 'legacy-pin', comment: 'comment', rects: [[.3, .2, .025, .018]] },
], pdfSavedAnnotations: [rect] };
const [area, ...other] = overviewRulerMarks({ ...base, attachments: [pdf] });
assert.equal(other.length, 0, 'Skip point notes and retain just the current annotation revision');
assert.equal(area.fraction, (1 + .3) / 4);
assert.equal(area.color, rect.color);
assert.equal(area.page, 2);
const docx = { id: 'docx%', name: 'native.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  documentHighlights: [{ id: 'docx/run', text: 'Native mark', color: '#ffff00', fraction: .5 }] };
const native = overviewRulerMarks({ ...base, attachments: [pdf, docx] });
assert.deepEqual(native.map(item => item.fraction), [area.fraction / 2, .75]);
assert.deepEqual(native.map(item => item.attachmentId), [pdf.id, docx.id]);
const pdfCopy = overviewRulerMarks({ ...base, attachments: [{ ...pdf, id: 'copy/pdf' }] })[0];
assert.equal(pdfCopy.id, remapOverviewRulerHandle(area.id, new Map([[pdf.id, 'copy/pdf']]), new Map()));
assert.equal(remapOverviewRulerHandle('source-right', new Map(), new Map()), 'source-right');
const source = { id: 'source', data: { ...base, stepKind: 'file', attachments: [docx] } };
const [saved] = overviewRulerMarks(source.data);
const draft = { id: 'new/stroke', text: 'Later mark', fraction: .8, color: 'yellow' };
setDraftDocxHighlights(docx, [...docx.documentHighlights, draft]);
const [, live] = overviewRulerMarks(liveDocxRulerData(source.data));
const edges = [saved, live].map(mark => ({ source: source.id, sourceHandle: mark.id }));
assert.equal(resolveRulerHandle(liveDocxRulerData(source.data), live.id), live.id);
assert.deepEqual(savedDocxRulerEdges([source], edges).map(e => e.sourceHandle), [saved.id, 'continue']);
assert.equal(edges[1].sourceHandle, live.id, 'Persistence must not change the live wire');
const committed = { ...source, data: { ...source.data, attachments: [{ ...docx, documentHighlights: [...docx.documentHighlights, draft] }] } };
assert.deepEqual(savedDocxRulerEdges([committed], edges), edges);
const across = { ...docx, documentHighlights: [saved, draft].map((part, index) => ({
  id: 'part' + index, text: part.text, fraction: part.fraction, strokeId: 'both/paragraphs',
})) };
const acrossNode = { ...source, data: { ...source.data, attachments: [across] } };
const acrossMarks = overviewRulerMarks(acrossNode.data);
assert.equal(acrossMarks.length, 1, 'One cross-paragraph gesture owns one port');
assert.equal(acrossMarks[0].documentMarkId, 'part0', 'Navigate to the first native range');
assert.equal(acrossMarks[0].text, saved.text + '\n' + draft.text);
const acrossWire = { source: source.id, sourceHandle: acrossMarks[0].id };
assert.deepEqual(savedDocxRulerEdges([acrossNode], [acrossWire]), [acrossWire]);
setDraftDocxHighlights(docx, []);
assert.deepEqual(overviewRulerMarks(liveDocxRulerData(source.data)), []);
setDraftDocxHighlights(docx, undefined);
assert.equal(liveDocxRulerData(source.data), source.data);
console.log('PASS overview ruler positions, PDF and DOCX marks, attachment scopes, and draft/saved wire endpoints');

const markdown = [
  'Intro outside any chapter.', '', '## First **chapter**', 'Top-level text.',
  '### Detail / %', 'Section body.', '#### Evidence', 'Nested evidence.',
  '~~~md', '# Sample code', '~~~', '', '> # Quoted heading', '', '$$', '# Formula', '$$', '',
  '### Detail / %', 'Repeated sibling.', '', 'Second chapter', '--------------', '',
  'Text outside first chapter.', '### Detail / %', 'Another parent.',
].join('\r\n');
const file = { id: 'doc/%文', name: 'source.MD', type: 'text/plain', content: markdown };
const material = { ...base, stepKind: 'file', attachments: [file, { ...file, id: 'txt', name: 'other.txt' }] };
const chapters = overviewRulerMarks(material);
assert.deepEqual(chapters.map(m => [m.text, m.chapter.kind]), [
  ['First chapter', 'chapter'], ['Detail / %', 'section'], ['Evidence', 'section'],
  ['Detail / %', 'section'], ['Second chapter', 'chapter'], ['Detail / %', 'section'],
]);
assert.ok(overviewRulerTicks(chapters, 100).every(tick => tick.left === 0 && tick.width === 20));
assert.deepEqual(chapters.filter(m => m.chapter.depth === 3).map(m => m.chapter.ordinal), [0, 1, 2]);
assert.equal(new Set(chapters.map(m => m.id)).size, chapters.length);
assert.ok(chapters.every(m => m.attachmentId === file.id && isOverviewRulerHandle(m.id)));
const [first, detail, , duplicate, , otherParent] = chapters;
assert.match(rulerChapterExcerpt(material, first.id), /Repeated sibling\./);
assert.match(rulerChapterExcerpt(material, detail.id), /Nested evidence\./);
assert.doesNotMatch(rulerChapterExcerpt(material, detail.id), /Top-level text|Repeated sibling|Another parent/);
assert.equal(rulerChapterExcerpt(material, duplicate.id), '### Detail / %\r\nRepeated sibling.');
assert.equal(rulerChapterExcerpt(material, otherParent.id), '### Detail / %\r\nAnother parent.');
const copied = { ...material, attachments: [{ ...file, id: 'copy/%文' }] };
assert.deepEqual(overviewRulerMarks(copied).map(m => m.id),
  chapters.map(m => remapOverviewRulerHandle(m.id, new Map([[file.id, 'copy/%文']]), new Map())));
const moved = { ...material, attachments: [{ ...file, content: '## Unrelated\n\n' + markdown }] };
assert.equal(rulerChapterExcerpt(moved, otherParent.id), rulerChapterExcerpt(material, otherParent.id));
for (const content of ['\uFEFF# Only chapter\r\nBody', '\uFEFF# First\r\nBody\r\n# Second\r\nEnd']) {
  const withBom = { ...material, attachments: [{ ...file, content }] };
  const found = overviewRulerMarks(withBom);
  assert.equal(found.length, content.includes('# Second') ? 2 : 1);
  for (const mark of found) {
    assert.equal(content[mark.chapter.start], '#', 'Markdown locations are offsets in the original file, including its BOM');
    assert.equal(rulerChapterExcerpt(withBom, mark.id).split('\r\n')[0], '# ' + mark.text);
  }
}
const turns = overviewRulerMarks({ ...base, question: markdown, response: markdown });
assert.equal(turns.length, 2 * chapters.length);
assert.equal(new Set(turns.map(m => m.id)).size, turns.length, 'A question and answer have separate heading identities');
assert.equal(overviewRulerMarks({ ...base, question: markdown, stepKind: 'python' }).length, 0);
assert.equal(overviewRulerMarks({ ...base, attachments: [{ ...pdf, extractedText: markdown }] }).filter(m => m.chapter).length, 0);
console.log('PASS chapter hierarchy, section ranges, duplicate headings, source identity and remapping');

const fileNode = { id: 'chapters', data: material };
const ancestor = { id: 'irrelevant ancestor', data: { ...base, response: 'Unrelated upstream turn.' } };
const current = { id: 'current', data: { ...base, question: 'Ask' } };
const later = { id: 'later', data: { ...base, question: 'Follow up' } };
const nodes = [fileNode, ancestor, current, later];
const chapterEdge = (mark, target = 'current') => ({
  id: target + mark.id, source: fileNode.id, target, sourceHandle: mark.id,
  data: { isCrossLink: true, chapterHandle: mark.id },
});
const chapterEdges = [chapterEdge(detail), chapterEdge(otherParent), chapterEdge(detail, 'later'),
  { id: 'before', source: ancestor.id, target: fileNode.id }, { id: 'after', source: current.id, target: later.id }];
const incoming = (ns = nodes, es = chapterEdges) => buildIncomingContext(later.id, ns, es);
const scopedContext = incoming();
assert.deepEqual(scopedContext.sources.filter(s => s.layer === 'reference'), [detail, otherParent].map(mark => ({
  layer: 'reference', refSourceId: fileNode.id, part: 'reference', chapterHandle: mark.id,
})));
const modelText = scopedContext.messages.map(m => m.content).join('\n');
const sentExcerpts = scopedContext.messages.filter(m => m.canvasSource.chapterHandle).map(m => m.content).join('\n');
assert.equal(upstreamParts(later.id, nodes, chapterEdges)[fileNode.id].text, sentExcerpts,
  'Source inspection and change detection use exactly the chapter content sent');
assert.match(modelText, /Nested evidence/);
const annotated = incoming(nodes, chapterEdges.map((edge, i) => i !== 1 ? edge : {
  ...edge, data: { ...edge.data, highlightPrompt: { before: 'Compare{', after: '}with the results' } },
}));
const amended = annotated.messages.find(m => m.canvasSource.chapterHandle === otherParent.id).content;
assert.match(amended, /Compare\{[\s\S]*Another parent\.\}with the results/);
assert.doesNotMatch(amended, /Unrelated upstream|Repeated sibling|Intro outside/);
assert.match(modelText, /Another parent/);
assert.doesNotMatch(modelText, /Unrelated upstream|Intro outside|Repeated sibling|Text outside first chapter/);
assert.deepEqual(scopedContext.images, []);
const revised = body => nodes.map(node => node !== fileNode ? node : {
  ...node, data: { ...material, attachments: [{ ...file, content: body }] },
});
const changedElsewhere = revised(markdown.replace('Intro outside any chapter.', 'A revised introduction.'));
assert.equal(upstreamFingerprint(later.id, changedElsewhere, chapterEdges), upstreamFingerprint(later.id, nodes, chapterEdges));
const changedInside = revised(markdown.replace('Nested evidence.', 'Updated observation.'));
assert.match(incoming(changedInside).messages[0].content, /Updated observation/);
assert.notEqual(upstreamFingerprint(later.id, changedInside, chapterEdges), upstreamFingerprint(later.id, nodes, chapterEdges));
const missing = revised('Entirely different text.');
const detachedEdges = chapterEdges.map(e => e.data?.chapterHandle ? { ...e, sourceHandle: 'out-right' } : e);
assert.ok(incoming(missing, detachedEdges).sources.every(s => s.refSourceId !== fileNode.id));
const ordinary = { id: 'whole file', source: fileNode.id, target: later.id };
assert.ok(incoming(nodes, [...chapterEdges, ordinary]).messages.some(m => m.content.includes('Intro outside any chapter.')));
assert.ok(incoming(nodes, chapterEdges.map(e => e.data?.chapterHandle
  ? { ...e, data: { ...e.data, isAssociation: true } } : e)).sources.every(s => s.refSourceId !== fileNode.id));
console.log('PASS scoped context, multiple references, regular links, missing headings and live upstream fingerprints');
