import type { Root } from 'mdast';
import { defaultSchema } from 'hast-util-sanitize';
import type { OverviewRulerMark } from './overview-ruler';
import { rulerHeadingTitle } from './ruler-chapters';

/** Tag the same top-level Markdown headings the graph indexes. Inline
 * rendering (links, math, image alt text) may change the DOM's textContent. */
export function remarkRulerHeadings() {
  return (tree: Root) => {
    for (const heading of tree.children) {
      if (heading.type !== 'heading') continue;
      const title = rulerHeadingTitle(heading);
      if (!title) continue;
      heading.data ??= {};
      heading.data.hProperties = { ...heading.data.hProperties, dataRulerHeading: title };
    }
  };
}

export const rulerHeadingAttributes = Object.fromEntries(
  ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(tag => [tag, [...(defaultSchema.attributes?.[tag] ?? []), 'dataRulerHeading']]),
);

export function indexRulerHeadings(scopes: Iterable<HTMLElement>) {
  const levels: HTMLElement[][] = Array.from({ length: 7 }, () => []);
  for (const scope of scopes) {
    for (const element of scope.querySelectorAll<HTMLElement>('[data-ruler-heading]')) {
      levels[Number(element.tagName.slice(1))]?.push(element);
    }
  }
  return (mark: OverviewRulerMark) => {
    if (!mark.chapter) return null;
    const level = levels[mark.chapter.depth];
    const byOrder = level[mark.chapter.ordinal];
    if (byOrder?.dataset.rulerHeading === mark.text) return byOrder;
    return level.filter(el => el.dataset.rulerHeading === mark.text)[mark.occurrence ?? 0] ?? byOrder ?? null;
  };
}

export function rulerHeadingRange(heading: HTMLElement): Range {
  const range = heading.ownerDocument.createRange();
  range.selectNodeContents(heading);
  return range;
}
