import type { Element, ElementContent, Root, RootContent, Text } from 'hast';
import type { Highlight } from '../types';
import { highlightOccurrences } from './highlight-match';

type TextParent = Root | Element;
type TextChunk = { node: Text; parent: TextParent; ranges: [start: number, end: number, id: string][] };
type TextPosition = { chunk: TextChunk; offset: number; end: number } | null;

const BLOCKS = new Set(['p', 'div', 'blockquote', 'li', 'pre', 'table', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** Mark rendered text, so a selection cannot split Markdown links or emphasis. */
export function rehypeUserHighlights(highlights: readonly Highlight[]) {
  return (tree: Root) => {
    const chunks: TextChunk[] = [];
    const positions: TextPosition[] = [];
    const characters: string[] = [];
    const codeBlocks: [number, number][] = [];
    let lastWasSpace = true;
    const boundary = () => {
      if (!lastWasSpace) { characters.push(' '); positions.push(null); lastWasSpace = true; }
    };
    const walk = (node: Root | RootContent, parent: TextParent | null) => {
      if (node.type === 'text' && parent) {
        const chunk: TextChunk = { node, parent, ranges: [] };
        chunks.push(chunk);
        for (let i = 0; i < node.value.length; i++) {
          const char = node.value[i];
          if (/\s/.test(char)) {
            if (lastWasSpace) {
              // Match collapsed whitespace but paint the complete indentation.
              const previous = positions.at(-1);
              if (previous?.chunk === chunk) previous.end = i + 1;
              continue;
            }
            characters.push(' ');
            lastWasSpace = true;
          } else { characters.push(char); lastWasSpace = false; }
          positions.push({ chunk, offset: i, end: i + 1 });
        }
        return;
      }
      if (node.type !== 'root' && node.type !== 'element') return;
      // KaTeX's MathML duplicates its visual text and is not a reading surface.
      if (node.type === 'element' && Array.isArray(node.properties.className)
        && node.properties.className.includes('katex-mathml')) return;
      const block = node.type === 'element' && BLOCKS.has(node.tagName);
      if (block || (node.type === 'element' && node.tagName === 'br')) boundary();
      const start = characters.length;
      for (const child of node.children) walk(child, node);
      if (node.type === 'element' && node.tagName === 'pre') codeBlocks.push([start, characters.length]);
      if (block) boundary();
    };
    walk(tree, null);
    const rendered = { text: characters.join(''), codeBlocks };

    for (const highlight of highlights) {
      const needle = highlight.text.replace(/\s+/g, ' ').trim();
      const id = encodeURIComponent(highlight.id);
      for (const { index: start } of highlightOccurrences(rendered, needle, highlight.codeBlock)) {
        for (let i = start; i < start + needle.length; i++) {
          const position = positions[i];
          if (!position) continue;
          const ranges = position.chunk.ranges;
          const last = ranges.at(-1);
          if (last?.[1] === position.offset && last[2] === id) last[1] = position.end;
          else ranges.push([position.offset, position.end, id]);
        }
      }
    }

    for (const chunk of chunks) {
      if (!chunk.ranges.length) continue;
      // Paint overlapping selections only once, retaining the owners of each
      // fragment so hovering a passage never lights up its unrelated neighbor.
      const boundaries = chunk.ranges.flatMap(([start, end, id]) => [
        { at: start, id, entering: true }, { at: end, id, entering: false },
      ]).sort((a, b) => a.at - b.at);
      const active = new Set<string>();
      const children: ElementContent[] = [];
      let cursor = 0;
      for (const { at, id, entering } of boundaries) {
        if (cursor < at) {
          const text: Text = { type: 'text', value: chunk.node.value.slice(cursor, at) };
          children.push(active.size ? { type: 'element', tagName: 'mark',
            properties: { className: ['highlight-mark'], dataHighlightIds: [...active].join(' ') },
            children: [text] } : text);
        }
        if (entering) active.add(id);
        else active.delete(id);
        cursor = at;
      }
      if (cursor < chunk.node.value.length) children.push({ type: 'text', value: chunk.node.value.slice(cursor) });
      const index = chunk.parent.children.indexOf(chunk.node);
      if (index >= 0) chunk.parent.children.splice(index, 1, ...children);
    }
  };
}
