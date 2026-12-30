// Keep every visual choice separate from the offsets and IDs used by the reader.
export const modes = [
  { key: '0', name: '现有数字' },
  { key: 'A', name: '原书章号' },
  { key: 'B', name: '章内展开' },
  { key: 'C', name: '标题旁注' },
  { key: '≡', name: '并排比较' },
];

export const overview = '≡';
export const lastId = handle => decodeURIComponent(handle.split('/').at(-1));
export const nameForMode = mode => mode === overview ? 'compare' : mode;

// Short forms are editorial suggestions for the fixtures, never replacement titles.
const aliases = {
  A1: '一支箭头', A2: '伸缩和方向', A3: '线性组合',
  B1: '输入与输出', B2: '列向量与映射', B3: '矩阵乘法与复合', B4: '对角和三角矩阵',
  B5: '初等矩阵', B6: '可逆矩阵',
  C1: '抽象线性空间', C2: '线性无关与基', C3: '坐标变换',
  D1: '像与核', D2: '不变的方向',
  stone: '石头上的水线', bridge1: '桥下', summer: '长长的午后', song: '一阵鸟鸣',
  mist: '晨雾里的渡口', bridge2: '桥下', ice: '碎冰', night: '天黑之前',
};
const compact = { stone: '水线', summer: '午后', mist: '渡口', song: '鸟鸣', night: '天黑前' };
const short = row => compact[row.id] || row.label;

export function describe(book) {
  const titles = new Set();
  const repeated = new Set();
  for (const { title } of book.entries) {
    if (titles.has(title)) repeated.add(title);
    titles.add(title);
  }
  let chapter, section;
  return book.entries.map(row => {
    if (row.depth <= 2) chapter = row.role === 'chapter' ? row : undefined;
    if (row.depth <= 3) section = row.role === 'section' ? row : undefined;
    const brief = row.titleShort || aliases[row.id] || row.title;
    const label = row.tag || brief;
    const parent = chapter?.tag || chapter?.titleShort;
    const caption = row.role === 'chapter' ? (row.tag ? row.tag + ' 大章 · 整章' : brief + ' · 整篇')
      : row.role === 'sub' ? section.tag + ' · 小节' + row.tag
      : row.role === 'section' ? row.tag ? row.tag + (row.special ? ' · 大补充' : ' · 节') : parent + ' · 段落'
      : row.role === 'part' ? '整篇' : row.id === 'intro' ? '卷首' : '卷末';
    return { ...row, brief, label, caption, chapter: chapter?.id, parent, section: section?.id,
      repeated: repeated.has(row.title) };
  });
}

// When the user picks a child, its ID becomes the handle on the shared PDF
// tick. The chapter and its first section must still be visible at that tick.
export function groupPages(entries) {
  const pages = new Map();
  for (const item of entries) {
    let group = pages.get(item.page);
    if (!group) pages.set(item.page, group = []);
    group.push(item);
  }
  return pages;
}

// The model proposal is a fixture. Check it against actual PDF lines, including
// the order of titles within each part. Identical headings consume distinct rows.
export function checkOutline(items, body) {
  const normalize = text => text.normalize('NFKC').replace(/\s/g, '');
  const start = item => item.mark.chapter.start;
  const chapters = items.filter(row => row.role === 'chapter');
  const sections = items.filter(row => row.role === 'section');
  const inIndex = new Set(), inPart = new Set();
  function compare(index, candidates, accepted) {
    if (!index || !candidates.length || start(candidates[0]) <= start(index)) return;
    const lines = body.slice(start(index), start(candidates[0])).split('\n').map(normalize);
    let cursor = 0;
    for (const row of candidates) {
      const title = normalize(row.title);
      const line = lines.indexOf(title, cursor);
      if (line < 0) continue;
      cursor = line + 1;
      if (normalize(body.slice(start(row)).split('\n', 1)[0]) === title) accepted.add(row.id);
    }
  }
  compare(items.find(row => row.id === 'intro'), chapters, inIndex);
  for (const part of items.filter(row => row.role === 'part')) {
    compare(part, items.filter(row => (row.role === 'chapter' || row.role === 'section')
      && start(row) > start(part) && start(row) < part.mark.chapter.end), inPart);
  }
  const all = [...chapters, ...sections];
  const matched = all.filter(row => inPart.has(row.id) && inIndex.has(row.chapter)).length;
  const numbered = chapters.every(row => row.tag) && sections.every(row => row.tag);
  return { matched, total: all.length, chapters: chapters.length, sections: sections.length,
    suggestion: matched && matched === all.length ? (numbered ? 'B' : 'C') : null };
}

export function rowLabel(group, mode, current) {
  const row = group[0];
  const child = group.find(r => r.role === 'section' && r !== row);
  if (mode === '0') return row.original ?? '';
  if (row.role === 'front') return mode === 'C' ? row.title : row.label;
  if (row.role === 'part') return mode === 'C' ? row.title.split(/\s/)[0] : '';
  if (row.role === 'chapter') {
    if (mode === 'C') return [row.tag, row.brief, child && '· ' + child.label].filter(Boolean).join('  ');
    if (mode === 'B' && current === row.id && child) return row.label + '  ·  ' + short(child);
    return row.label;
  }
  if (mode === 'B' && row.chapter === current) return short(row) + (row.special ? ' ' + row.special : '');
  if (mode === 'C') return row.repeated ? row.parent + ' · ' + row.brief
    : [row.tag, row.brief, row.special && '· ' + row.special].filter(Boolean).join('  ');
  return '';
}

export function rules(book) {
  if (book.id === 'algebra') return [
    { title: '按字母找大章', note: '第 1 页说明了编号方式。目录和正文都用 A 至 D 标记大章，C1 是 C 章里的第一节。', links: [['intro', '看栏目说明'], ['C', 'C 大章'], ['C1', 'C1']] },
    { title: '大补充保留节号', note: 'B4 在目录中独占一行。C1 末尾的普通补充没有节号，随本节一起引用。', links: [['p1', '看分篇目录'], ['B4', 'B4 大补充'], ['C1-2', '普通补充']] },
    { title: '同一页可以有四个起点', note: 'C 大章、C1 和两个小节都始于第 13 页。保留各自的标题位置，选 C1 时跳过大章导言。', links: [['C', '整章'], ['C1', '只看 C1'], ['C1-1', '只看定义']] },
  ];
  return [
    { title: '用短标题标记随笔', note: '正文用大标题区分篇章，小标题表示段落。标尺上用“河弯”指代《河流在这里拐了一个弯》，引用时保留原题。', links: [['intro', '看目录'], ['bend', '看原题']] },
    { title: '分开两处「桥下」', note: '两段的标题一样。第一处写木桥，第二处写铁桥。用所属章名和正文位置区分两处引用。', links: [['bridge1', '春雨 · 桥下'], ['bridge2', '河弯 · 桥下']] },
    { title: '不把标题中的数字当章号', note: '“第一场春雨过后”是一个完整标题。其余三章没有连续序号，所以保留题意。', links: [['spring', '看第一篇']] },
  ];
}
