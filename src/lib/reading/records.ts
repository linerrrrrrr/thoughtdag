import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { isViewerMode } from '../viewer-mode';
import { findPassage, markRead, sourceRef, recordKey, type Quote, type ReadKind, type ReadMark, type SourceRef, type ReadingRecord, type ReadingSource } from './model';
import { findSource, readingSource } from './sources';

export const emptyRecord: ReadingRecord = {};

export function updateRecord(ref: SourceRef, apply: (r: ReadingRecord) => ReadingRecord) {
  if (isViewerMode || useProjects.getState().switching) return;
  const state = useStore.getState();
  if (!findSource(state.nodes, ref)) return;
  const key = recordKey(ref);
  const old = state.readingRecords[key] ?? emptyRecord;
  const next = apply(old);
  if (next === old) return;
  useStore.setState({ readingRecords: { ...state.readingRecords, [key]: next } });
}

export function readQuotes(quotes: Quote[], kind: ReadKind, ms = 0, surface?: ReadMark['surface']) {
  const first = quotes[0];
  if (!first) return;
  const at = Date.now();
  const marks = quotes.map(({ start, text, page }) => ({ start, text, page, kind, ms: ms / quotes.length,
    ...(surface && kind !== 'dwell' && { surface }) }));
  updateRecord(first, r => markRead(r, marks, at));
}

export function rangeQuote(source: ReadingSource, range: Range, text: string, page?: number, root?: Element): Quote {
  const parent = range.startContainer.nodeType === 1 ? range.startContainer as Element : range.startContainer.parentElement;
  const scope = root ?? parent?.closest('.tdag-textlayer,[data-reader-highlight-content],[data-reading-text]') ?? parent;
  let before = '', after = '';
  if (scope?.contains(range.commonAncestorContainer)) {
    const around = range.cloneRange();
    around.selectNodeContents(scope);
    around.setEnd(range.startContainer, range.startOffset);
    before = around.toString().slice(-120);
    around.selectNodeContents(scope);
    around.setStart(range.endContainer, range.endOffset);
    after = around.toString().slice(0, 120);
  }
  const start = findPassage(source, text, page, before, after);
  const time = start !== undefined ? source.parts.find(p => p.start <= start && p.end > start)?.time?.[0] : undefined;
  return { ...sourceRef(source), text, page, start, time };
}

export function recordPen(nodeId: string, fileId: string | undefined, text: string, range: Range, ms = 0) {
  const node = useStore.getState().nodes.find(n => n.id === nodeId);
  if (!node || !['file', 'markdown'].includes(node.data.stepKind ?? '')) return;
  const file = node.data.attachments?.find(f => f.id === fileId);
  const element = range.startContainer.parentElement;
  readQuotes([rangeQuote(readingSource(nodeId, node.data, file), range, text)], 'pen', ms,
    element?.closest('.react-flow__node') ? 'node' : 'detail');
}
