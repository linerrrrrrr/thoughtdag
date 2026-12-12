import { generateId } from '../utils';

export interface DocxChapter {
  id: string;
  text: string;
  depth: number;
  fraction: number;
  prefix: string;
  suffix: string;
}

/** Direct outline levels override paragraph styles. Level 9 explicitly means body text. */
export function docxHeadingDepth(ns: string | null, stylesXml?: string) {
  const child = (el: Element | undefined, name: string) =>
    Array.from(el?.children ?? []).find(item => item.namespaceURI === ns && item.localName === name);
  const value = (el: Element | undefined, name: string) => child(el, name)?.getAttributeNS(ns, 'val');
  const outline = (props?: Element) => {
    const level = value(props, 'outlineLvl');
    if (level && /^[0-9]$/.test(level)) return level === '9' ? 0 : Number(level) + 1;
  };
  const named = (name?: string | null) => {
    const match = name?.trim().match(/^(?:heading|标题|標題)\s*([1-9])$/i);
    if (match) return Number(match[1]);
  };
  const styles = new Map<string, Element>();
  if (stylesXml) {
    const doc = new DOMParser().parseFromString(stylesXml, 'application/xml');
    for (const style of doc.getElementsByTagNameNS(ns, 'style')) {
      const id = style.getAttributeNS(ns, 'styleId');
      if (id && style.getAttributeNS(ns, 'type') === 'paragraph') styles.set(id, style);
    }
  }
  const depths = new Map<string, number>();
  function inherited(id: string) {
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const style = styles.get(id);
      const depth = outline(child(style, 'pPr')) ?? named(value(style, 'name')) ?? named(id);
      if (depth !== undefined) return depth;
      id = value(style, 'basedOn') ?? '';
    }
    return 0;
  }
  return (paragraph: Element) => {
    const props = child(paragraph, 'pPr');
    const direct = outline(props);
    if (direct !== undefined) return direct;
    const id = value(props, 'pStyle');
    if (!id) return 0;
    if (!depths.has(id)) depths.set(id, inherited(id));
    return depths.get(id)!;
  };
}

/** Match the title, then the following passage and finally both neighbors.
 * Each key must identify one heading on both sides of a save. */
export function docxChapterIndex(body: string, headings: { start: number; end: number; depth: number }[],
  previous: readonly DocxChapter[]): DocxChapter[] {
  const current = headings.flatMap(({ start, end, depth }) => {
    const text = body.slice(start, end).replace(/\s+/g, ' ').trim();
    if (!text) return [];
    return [{ text, depth, fraction: start / body.length,
      prefix: body.slice(Math.max(0, start - 40), start).trimEnd().split('\n').at(-1) ?? '',
      suffix: body.slice(end, end + 40).trimStart().split('\n')[0] }];
  });
  const keys = ({ depth, text, suffix, prefix }: Omit<DocxChapter, 'id'>) =>
    [JSON.stringify([depth, text]), JSON.stringify([depth, text, suffix]), JSON.stringify([depth, text, suffix, prefix])];
  const old = new Map<string, string | undefined>(), counts = new Map<string, number>();
  for (const item of previous) {
    for (const name of keys(item)) old.set(name, old.has(name) ? undefined : item.id);
  }
  for (const item of current) {
    for (const name of keys(item)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const unique = (name: string) => counts.get(name) === 1 ? old.get(name) : undefined;
  return current.map(item => ({ ...item, id: keys(item).map(unique).find(Boolean) ?? generateId() }));
}
