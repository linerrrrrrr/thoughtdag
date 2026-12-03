import type { Element, ElementContent, Root } from 'hast';

/** Insert references into sanitized prose so the surrounding Markdown,
 * including nested emphasis, lists and links, keeps its original structure. */
export function rehypeDigestPages() {
  function walk(parent: Root | Element) {
    parent.children = parent.children.flatMap((child): typeof parent.children => {
      if (child.type === 'element' && !['a', 'button', 'code', 'pre', 'kbd', 'samp', 'math'].includes(child.tagName)) walk(child);
      if (child.type !== 'text') return [child];
      const parts: ElementContent[] = [];
      let end = 0;
      for (const match of child.value.matchAll(/\(p\.\s?(\d+)\)/g)) {
        if (match.index > end) parts.push({ type: 'text', value: child.value.slice(end, match.index) });
        parts.push({
          type: 'element', tagName: 'button', properties: { type: 'button', dataDigestPage: match[1] },
          children: [{ type: 'text', value: 'p.' + match[1] }],
        });
        end = match.index + match[0].length;
      }
      if (!end) return [child];
      if (end < child.value.length) parts.push({ type: 'text', value: child.value.slice(end) });
      return parts;
    });
  }
  return walk;
}
