import type { Element, ElementContent, Root, Text } from 'hast';
import type { Reference } from '../types';

function citationSource(reference: Reference) {
  if (!reference?.url || !URL.canParse(reference.url)) return undefined;
  const url = new URL(reference.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const title = typeof reference.title === 'string' ? reference.title.trim() : '';
  return { href: url.href, hint: title && title !== url.hostname ? title + '\n' + url.hostname : url.hostname };
}

// Runs on sanitized prose, before syntax highlighting and math rendering.
export function rehypeWebCitations(references: readonly Reference[]) {
  const sources = references.map(citationSource);
  const hints = new Map(sources.flatMap(source => source ? [[source.href, source.hint] as const] : []));

  function linkNumbers(node: Text): ElementContent[] {
    const text = node.value;
    const parts: ElementContent[] = [];
    let end = 0;
    for (const match of text.matchAll(/\[([1-9]\d*)\]/g)) {
      const source = sources[Number(match[1]) - 1];
      if (!source) continue;
      if (match.index > end) parts.push({ type: 'text', value: text.slice(end, match.index) });
      parts.push({
        type: 'element', tagName: 'a',
        properties: { href: source.href, title: source.hint, ariaLabel: match[0] + ' ' + source.hint },
        children: [{ type: 'text', value: match[0] }],
      });
      end = match.index + match[0].length;
    }
    if (!end) return [node];
    if (end < text.length) parts.push({ type: 'text', value: text.slice(end) });
    return parts;
  }

  function walk(parent: Root | Element) {
    parent.children = parent.children.flatMap((child): typeof parent.children => {
      if (child.type === 'text') return linkNumbers(child);
      if (child.type !== 'element') return [child];
      if (child.tagName === 'a') {
        // Some providers already link the citation. Keep the authored text and destination.
        const href = child.properties.href;
        if (!child.properties.title && typeof href === 'string' && URL.canParse(href)) {
          const hint = hints.get(new URL(href).href);
          if (hint) child.properties.title = hint;
        }
      } else if (!['code', 'pre', 'kbd', 'samp', 'math'].includes(child.tagName) && !child.properties.dataNodeCite) {
        walk(child);
      }
      return [child];
    });
  }
  return walk;
}
