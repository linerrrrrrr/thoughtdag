import { lineAt, ordered, spans, structureProblem, type Passage, type Section, type Structure } from './model';

export interface Run extends Passage { id: string }
export interface Chapter extends Section {
  parentId: string;
  end: number;
  children: string[];
  ranges: Passage[];
  swatch: number;
}
export interface ChapterTree {
  index: Structure;
  nodes: Map<string, Chapter>;
  roots: string[];
  runs: Run[];
  gaps: Run[];
}

export interface ChapterCut extends Passage {
  id: string;
  parentId: string;
  title: string;
  replace?: Passage;
  chosenParent?: boolean;
  typed?: boolean;
  inside?: Passage;
}

const inks = ['#bb5586', '#7461c9', '#387ec9', '#a656b0', '#487f9b', '#098d81', '#b88b30', '#67843b', '#cd6446'];
export const ink = (swatch: number) => inks[swatch] ?? 'var(--color-accent)';

// Ignore numbering when assigning a color. Once edited, the color lives with the section ID.
function chooseSwatch(title: string, parent: number | undefined, siblings: Set<number>, ancestor?: number) {
  let key = 0;
  for (const c of title.normalize('NFKC').replace(/^(?:#[A-Z]+\d+\.?|第[\d一二三四五六七八九十百A-Z]+大?(?:章|节|部分)|\([\d一二三四五六七八九十]+\))\s*/i, '')
    .replace(/[\p{P}\s]/gu, '')) key = (Math.imul(key, 31) + c.codePointAt(0)!) >>> 0;
  const first = key % inks.length;
  const hues = [332, 251, 211, 293, 201, 175, 40, 84, 13];
  const distance = (a: number, b: number) => Math.min(Math.abs(hues[a] - hues[b]), 360 - Math.abs(hues[a] - hues[b]));
  for (const min of [66, 40, 20, 0]) {
    for (let i = 0; i < inks.length; i++) {
      const candidate = (first + i) % inks.length;
      if (candidate === parent || candidate === ancestor || siblings.has(candidate)) continue;
      if (parent != null && distance(candidate, parent) < min) continue;
      if (ancestor != null && distance(candidate, ancestor) < min) continue;
      if ([...siblings].every(sw => distance(candidate, sw) >= min)) return candidate;
    }
  }
  for (let i = 0; i < inks.length; i++) {
    const candidate = (first + i) % inks.length;
    if (candidate !== parent && candidate !== ancestor) return candidate;
  }
  return first;
}

export function lineage(tree: ChapterTree, id: string) {
  const path: string[] = [];
  let node = tree.nodes.get(id);
  while (node && path.length < 9) {
    path.unshift(node.id);
    node = tree.nodes.get(node.parentId);
  }
  return path;
}

function append(runs: Run[], start: number, end: number, id: string) {
  if (start >= end) return;
  const last = runs.at(-1);
  if (last && last.end === start && last.id === id) last.end = end;
  else runs.push({ start, end, id });
}

export function ownerAt(tree: ChapterTree, at: number) {
  return tree.runs[lineAt(tree.runs, at)]?.id ?? '';
}

/** The runs partition the entire document. A parent covers its own runs and all descendant runs. */
export function chapterTree(index: Structure): ChapterTree {
  const ends = spans(index), nodes = new Map<string, Chapter>(), roots: string[] = [];
  const points: { start: number; close: boolean; node: Chapter }[] = [];
  const stack: Chapter[] = [];
  for (const row of ordered(index.sections)) {
    const end = ends.get(row.id)!;
    // A pending suggestion is shown in its prospective place, but must not
    // close a confirmed branch until the user accepts it.
    let count = stack.length;
    while (count && (stack[count - 1].depth >= row.depth || stack[count - 1].end <= row.start)) count--;
    const parent = row.parentId != null ? nodes.get(row.parentId) : stack[count - 1];
    const ranges = row.ranges ?? [{ start: row.start, end }];
    const node: Chapter = { ...row, parentId: parent?.id ?? '', end, children: [], ranges, swatch: row.swatch ?? -1 };
    nodes.set(row.id, node);
    (parent?.children ?? roots).push(row.id);
    if (row.disabled) continue;
    stack.length = count;
    stack.push(node);
    for (const range of ranges) {
      points.push({ start: range.start, close: false, node }, { start: range.end, close: true, node });
    }
  }
  const tint = (ids: string[], parent?: number, ancestor?: number) => {
    const group = ids.map(id => nodes.get(id)!);
    const used = new Set(group.map(row => row.swatch).filter(sw => sw >= 0));
    for (const row of group.sort((a, b) => a.title < b.title ? -1 : a.title > b.title ? 1 : 0)) {
      if (row.swatch < 0) row.swatch = chooseSwatch(row.title, parent, used, ancestor);
      used.add(row.swatch);
      if (row.children.length) tint(row.children, row.swatch, parent);
    }
  };
  tint(roots);
  const runs: Run[] = [];
  points.sort((a, b) => a.start - b.start || Number(b.close) - Number(a.close) || a.node.depth - b.node.depth);
  const active = new Map<string, Chapter>();
  let from = 0;
  for (const p of points) {
    if (from < p.start) append(runs, from, p.start, [...active.keys()].at(-1) ?? '');
    if (p.close) active.delete(p.node.id);
    else active.set(p.node.id, p.node);
    from = p.start;
  }
  append(runs, from, index.body.length, '');
  const gaps = runs.filter(r => !r.id && index.body.slice(r.start, r.end).trim());
  return { index, nodes, roots, runs, gaps };
}

function replaceRange(runs: Run[], range: Passage, id: string, keep?: Set<string>) {
  const result: Run[] = [];
  for (const r of runs) {
    if (r.end <= range.start || r.start >= range.end || keep?.has(r.id)) {
      append(result, r.start, r.end, r.id);
      continue;
    }
    append(result, r.start, range.start, r.id);
    append(result, Math.max(r.start, range.start), Math.min(r.end, range.end), id);
    append(result, range.end, r.end, r.id);
  }
  return result;
}

// Rebuild the aggregate spans from one edited partition. Keep ID and color even
// when a chapter now owns two separate passages on opposite sides of the cut.
function materialize(tree: ChapterTree, nodes: Map<string, Chapter>, runs: Run[]): Structure {
  const parts = new Map<string, Passage[]>();
  for (const r of runs) {
    let row = nodes.get(r.id);
    for (let i = 0; row && i < 9; i++) {
      const ranges = parts.get(row.id) ?? [];
      const last = ranges.at(-1);
      if (last?.end === r.start) last.end = r.end;
      else ranges.push({ start: r.start, end: r.end });
      parts.set(row.id, ranges);
      row = nodes.get(row.parentId);
    }
  }
  const sections: Section[] = [];
  for (const node of nodes.values()) {
    const ranges = parts.get(node.id);
    if (!ranges?.length && !node.disabled) continue;
    const { id, parentId, title, swatch, disabled, hidden, confidence, source } = node;
    const parent = nodes.get(parentId);
    const depth = parent ? Math.max(node.depth, parent.depth + 1) : node.depth;
    const start = ranges?.[0].start ?? node.start, end = ranges?.at(-1)?.end ?? node.end;
    if (!disabled && !tree.index.body.slice(start, end).trim()) continue;
    sections.push({ id, title, depth, start, end, swatch, source, disabled, hidden, confidence, rulerLabel: node.rulerLabel,
      parentId: parent && parts.has(parent.id) ? parent.id : '', ranges: ranges && ranges.length > 1 ? ranges : undefined });
  }
  return { ...tree.index, sections: ordered(sections) };
}

export function cutParents(tree: ChapterTree, range: Passage, exclude = '') {
  const first = lineage(tree, ownerAt(tree, range.start));
  const last = lineage(tree, ownerAt(tree, range.end - 1));
  return first.filter(id => id !== exclude && !lineage(tree, id).includes(exclude) &&
    last.includes(id) && tree.nodes.get(id)!.depth < 9).reverse();
}

export function suggestedParent(tree: ChapterTree, range: Passage) {
  const node = tree.nodes.get(cutParents(tree, range)[0]);
  if (!node) return '';
  return node.start === range.start && node.end === range.end ? node.parentId : node.id;
}

export function makeCut(tree: ChapterTree, cut: ChapterCut): Structure {
  const { id, parentId, title, start, end, replace } = cut;
  const old = tree.nodes.get(id), parent = tree.nodes.get(parentId);
  const children = new Set([...tree.nodes.keys()].filter(key => key !== id && lineage(tree, key).includes(id)));
  let runs = tree.runs;
  if (replace && old) {
    const neighbor = (at: number) => {
      const other = at < 0 || at >= tree.index.body.length ? '' : ownerAt(tree, at);
      return !other || other === id || children.has(other) ? old.parentId : other;
    };
    if (start > replace.start) runs = replaceRange(runs, { start: replace.start, end: Math.min(start, replace.end) }, neighbor(replace.start - 1), children);
    if (end < replace.end) runs = replaceRange(runs, { start: Math.max(end, replace.start), end: replace.end }, neighbor(replace.end), children);
  }
  const nodes = new Map(tree.nodes);
  const depth = parentId === old?.parentId ? old.depth : (parent?.depth ?? 0) + 1;
  if (old && old.depth !== depth) {
    for (const key of children) {
      const node = nodes.get(key)!;
      nodes.set(key, { ...node, depth: node.depth + depth - old.depth });
    }
  }
  const used = new Set((parent?.children ?? tree.roots).map(key => nodes.get(key)!.swatch));
  nodes.set(id, { id, title, parentId, depth, start, end, ranges: [cut], children: old?.children ?? [], rulerLabel: old?.rulerLabel,
    swatch: old?.swatch ?? chooseSwatch(title, parent?.swatch, used, parent && nodes.get(parent.parentId)?.swatch), source: 'manual' });
  runs = replaceRange(runs, cut, id, children);
  return materialize(tree, nodes, runs);
}

/** Rename or reparent an entire subtree without filling in the gaps of a split chapter. */
export function editChapter(tree: ChapterTree, id: string, title: string, parentId: string) {
  const row = tree.nodes.get(id);
  if (!row || lineage(tree, parentId).includes(id)) return tree.index;
  const nodes = new Map(tree.nodes);
  const depth = row.parentId === parentId ? row.depth : (nodes.get(parentId)?.depth ?? 0) + 1;
  nodes.set(id, { ...row, title: title.trim(), parentId, depth, source: 'manual' });
  if (row.depth !== depth) for (const item of tree.nodes.values()) {
    if (item.id !== id && lineage(tree, item.id).includes(id)) {
      nodes.set(item.id, { ...item, depth: item.depth + depth - row.depth });
    }
  }
  return materialize(tree, nodes, tree.runs);
}

/** Add recovered headings without flattening a manual split or changing its ownership. */
export function mergeHeadings(index: Structure, headings: Section[], ai = false) {
  const rows = ordered(index.sections);
  const at = new Map(rows.map(row => [row.start, row]));
  const ids = new Set(rows.map(row => row.id));
  const fresh: Section[] = [];
  for (const candidate of ordered(headings)) {
    const same = at.get(candidate.start);
    if (same) {
      if (ai && same.source !== 'manual' && !candidate.disabled &&
        (candidate.title !== same.title || (candidate.rulerLabel && candidate.rulerLabel !== same.rulerLabel))) {
        rows[rows.indexOf(same)] = { ...same, title: candidate.title, rulerLabel: candidate.rulerLabel ?? same.rulerLabel,
          source: 'ai', confidence: candidate.confidence, disabled: false };
      }
      continue;
    }
    if (ids.has(candidate.id)) continue;
    ids.add(candidate.id);
    at.set(candidate.start, candidate);
    fresh.push(candidate);
  }
  const natural = { ...index, sections: ordered([...rows, ...fresh]) };
  if (!structureProblem(natural)) return natural.sections;
  // Explicit bounds can conflict with a recovered peer. Split just the containing run.
  let current: Structure = { ...index, sections: rows };
  const ends = spans(natural);
  for (const row of fresh) {
    const tree = chapterTree(current);
    const run = tree.runs[lineAt(tree.runs, row.start)];
    const owner = tree.nodes.get(run?.id);
    if (!run || (owner?.source === 'manual' && row.depth <= owner.depth)) continue;
    const parents = lineage(tree, run.id).filter(id => tree.nodes.get(id)!.depth < row.depth);
    const parentId = parents.at(-1) ?? '';
    const end = Math.min(run.end, ends.get(row.id) ?? run.end);
    if (end <= row.start || !index.body.slice(row.start, end).trim()) continue;
    if (row.disabled) {
      current = { ...current, sections: ordered([...current.sections, { ...row, parentId, end }]) };
      continue;
    }
    const next = makeCut(tree, { id: row.id, start: row.start, end, title: row.title, parentId });
    next.sections = next.sections.map(s => s.id === row.id ? { ...s, source: row.source, confidence: row.confidence, rulerLabel: row.rulerLabel } : s);
    if (!structureProblem(next)) current = next;
  }
  return current.sections;
}

export function assignPassage(tree: ChapterTree, range: Passage, id: string) {
  return materialize(tree, tree.nodes, replaceRange(tree.runs, range, id));
}

export function removeChapter(tree: ChapterTree, id: string, leaveGap: boolean) {
  const row = tree.nodes.get(id);
  if (!row) return tree.index;
  const nodes = new Map(tree.nodes);
  nodes.delete(id);
  for (const node of tree.nodes.values()) {
    if (node.id !== id && lineage(tree, node.id).includes(id)) {
      nodes.set(node.id, { ...node, depth: node.depth - 1, parentId: node.parentId === id ? row.parentId : node.parentId });
    }
  }
  const runs = tree.runs.map((r, i, all) => r.id === id
    ? { ...r, id: leaveGap ? '' : row.parentId || all[i - 1]?.id || all[i + 1]?.id || '' } : r);
  return materialize(tree, nodes, runs);
}
