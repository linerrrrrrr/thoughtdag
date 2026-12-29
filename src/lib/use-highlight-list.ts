import { useLayoutEffect, useMemo, useRef } from 'react';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { isContentKind } from './content';
import { inputGraph } from './node-input-sources';
import { linkedHighlight } from './overview-ruler';

type Branches = ReadonlyMap<string, readonly string[]>;
const none: Branches = new Map();

// The list groups occurrences by highlight ID. Only show reachable question
// branches, not attachment references or hidden side conversations.
export function useHighlightBranches(nodeId: string, open: boolean, attachmentId?: string): Branches {
  const graph = useStore(state => open && state.edges.length ? inputGraph(state) : undefined);
  return useMemo(() => {
    const source = graph?.byId.get(nodeId);
    if (!graph || !source) return none;
    const targets = new Map<string, string[]>();
    for (const edge of graph.edges) {
      if (edge.source !== nodeId || edge.hidden) continue;
      const target = graph.byId.get(edge.target);
      if (!target || target.hidden || target.data.archived || target.data.stepKind === 'frame' || isContentKind(target.data.stepKind)) continue;
      const mark = linkedHighlight(source.data, edge);
      if (!mark || (mark.attachmentId && (edge.data?.isCrossLink || target.data.excludedAttachmentIds?.includes(mark.attachmentId)))) continue;
      if (attachmentId ? mark.attachmentId !== attachmentId || !mark.documentMarkId : !!mark.documentMarkId) continue;
      const id = mark.documentMarkId ?? decodeURIComponent(mark.id.split('/')[3]);
      const list = targets.get(id);
      if (!list) targets.set(id, [target.id]);
      else if (!list.includes(target.id)) list.push(target.id);
    }
    return targets.size ? targets : none;
  }, [graph, nodeId, attachmentId]);
}

// Measure the full passages without reserving room for the disclosure. This
// lets the last line reclaim its width when the card or reading panel grows.
export function usePassageLayout(open: boolean, entries: readonly unknown[], branches?: Branches) {
  const list = useRef<HTMLUListElement>(null);
  const lang = useI18n(state => open ? state.lang : undefined);
  // A streaming answer elsewhere changes the graph but not the space the
  // actions take. Remeasure only when a row gains, loses or resizes a link.
  const branchCounts = branches?.size && JSON.stringify(Array.from(branches, ([id, targets]) => [id, targets.length]));
  useLayoutEffect(() => {
    const element = list.current;
    if (!open || !element || !entries.length) return;
    let width = -1;
    const measure = () => {
      const nextWidth = element.clientWidth;
      if (!nextWidth || width === nextWidth) return;
      width = nextWidth;
      const passages = [...element.querySelectorAll<HTMLElement>('.node-highlight-passage')];
      if (!passages.length) return;
      element.toggleAttribute('data-measuring', true);
      const style = getComputedStyle(passages[0]);
      const line = parseFloat(style.lineHeight);
      const limit = Number(style.getPropertyValue('--highlight-lines'));
      const lines = passages.map(passage => Math.round(passage.scrollHeight / line));
      element.toggleAttribute('data-measuring', false);
      element.toggleAttribute('data-wrapped', lines.some(count => count > 1));
      passages.forEach((passage, i) => passage.toggleAttribute('data-overflow', lines[i] > limit));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, entries, lang, branchCounts]);
  return list;
}
