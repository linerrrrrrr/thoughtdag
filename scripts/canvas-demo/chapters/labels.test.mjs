import assert from 'node:assert/strict';
import test from 'node:test';
import { algebra, essays } from './books.mjs';
import { checkOutline, describe, groupPages, rowLabel } from './labels.mjs';

// Small fixture of the same ordered titles used to print the demo PDFs.
function outline(book) {
  let body = '';
  const entries = [];
  const add = (row, page, contents = []) => {
    const start = body.length;
    entries.push({ ...row, page, mark: { chapter: { start } } });
    body += [row.title, ...contents.map(item => item.title)].join('\n') + '\n';
  };
  let page = 1;
  add(book.intro, page++, book.parts.flatMap(([, chapters]) => chapters));
  for (const [part, chapters] of book.parts) {
    add(part, page++, chapters.flatMap(chapter => [chapter, ...chapter.children]));
    const current = entries.at(-1);
    for (const chapter of chapters) {
      add(chapter, page);
      for (const section of chapter.children) add(section, page++);
    }
    current.mark.chapter.end = body.length;
  }
  const items = describe({ entries });
  return { items, body, pages: groupPages(items) };
}

test('the same page keeps its chapter, first section and native reference IDs', () => {
  const { items, pages, body } = outline(algebra);
  const shared = pages.get(13);
  assert.deepEqual(shared.map(item => item.id), ['C', 'C1']);
  assert.equal(rowLabel(shared, 'A', 'C'), 'C');
  assert.equal(rowLabel(shared, 'B', 'B'), 'C');
  assert.match(rowLabel(shared, 'B', 'C'), /C\s*·\s*C1/);
  assert.match(rowLabel(pages.get(9), 'C', 'C'), /B4.*大补充/);
  assert.equal(rowLabel(pages.get(9), 'B', 'C'), '');
  assert.deepEqual(checkOutline(items, body), { matched: 18, total: 18, chapters: 4, sections: 14, suggestion: 'B' });
});

test('two identical unnumbered headings stay distinguishable by their parent', () => {
  const { items, pages, body } = outline(essays);
  assert.equal(rowLabel(pages.get(4), 'C'), '春雨 · 桥下');
  assert.equal(rowLabel(pages.get(9), 'C'), '河弯 · 桥下');
  assert.equal(rowLabel(pages.get(3), 'A'), '春雨');
  assert.equal(items.find(item => item.id === 'spring').title, '第一场春雨过后');
  assert.deepEqual(checkOutline(items, body), { matched: 12, total: 12, chapters: 4, sections: 8, suggestion: 'C' });
});

test('missing or mismatched titles withhold the suggested view', () => {
  const { items, body } = outline(essays);
  const firstPartChanged = body.replace('桥下', '桥头');
  assert.equal(checkOutline(items, firstPartChanged).matched, 11);
  assert.equal(checkOutline(items, firstPartChanged).suggestion, null);
  const misplaced = items.find(item => item.id === 'bridge2');
  misplaced.mark.chapter.start++;
  assert.equal(checkOutline(items, body).suggestion, null);
  assert.equal(checkOutline(items, body.replace('第一场春雨过后', '第一场大雨过后')).suggestion, null);
});
