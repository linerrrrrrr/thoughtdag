import type { ThoughtData, ThoughtNode } from '../types';

// Restored cards can be shorter than the current manual minimum.
export const conversationMinHeight = 240;
export const goldenRatio = (1 + Math.sqrt(5)) / 2;

/** Start Chat and Agent cards at the landscape golden preset without locking future resizes. */
export function withInitialQuestionHeight(node: ThoughtNode & { width: number }): ThoughtNode {
  const height = Math.max(conversationMinHeight, node.width / goldenRatio);
  return { ...node, height, data: { ...node.data, contentHeightIntent: { content: null, height } } };
}

type ContentHeightMeasure = (width?: number) => number | undefined;

/** Read the numeric dimensions used by older nodes' React Flow styles. */
export function pixelDimension(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : undefined;
  if (typeof value !== 'string') return;
  const match = value.trim().match(/^(\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:px)?$/i);
  const size = match ? Number(match[1]) : NaN;
  return Number.isFinite(size) && size > 0 ? size : undefined;
}

/** Prefer saved canvas geometry even if the last rendered measurement is stale. */
export function recordedNodeWidth(node: Pick<ThoughtNode, 'width' | 'style' | 'measured'>): number | undefined {
  return pixelDimension(node.width) ?? pixelDimension(node.style?.width) ?? pixelDimension(node.measured?.width);
}

/** Size the writing area in its own CSS pixels, including soft wraps and a trailing newline. */
export function fitQuestionTextarea(input: HTMLTextAreaElement): boolean {
  // Measure against the native one-row height even when an attachment tray
  // gives the field extra space. Suppress the temporary scrollbar during reflow.
  input.style.height = 'auto';
  input.style.flex = 'none';
  input.style.overflowY = 'hidden';
  const rowHeight = input.clientHeight;
  const border = input.offsetHeight - rowHeight;
  const textHeight = input.scrollHeight;
  input.style.flex = '';
  input.style.overflowY = '';
  input.style.height = `${textHeight + border}px`;
  return textHeight > rowHeight + 1;
}

/** Measure the draft's natural canvas height while preserving the saved dimensions. */
export function measureDraftCardHeight(card: HTMLElement): number {
  const height = card.style.height;
  const resized = card.dataset.thoughtResized;
  try {
    card.style.height = 'auto';
    delete card.dataset.thoughtResized;
    return card.offsetHeight;
  } finally {
    card.style.height = height;
    if (resized !== undefined) card.dataset.thoughtResized = resized;
  }
}

// A compact content identity prevents a height chosen for an expanded view
// being applied to a different question or answer after edits or undo/redo.
export function contentHeightKey(data: Pick<ThoughtData, 'question' | 'response' | 'responseIndex'>): string {
  const text = `${data.question.length}:${data.question}${data.response.length}:${data.response}:${data.responseIndex}`;
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 3266489917);
  }
  return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

export function intendedContentHeight(data: ThoughtData, resizing = false): number | undefined {
  const intent = data.contentHeightIntent;
  if (!intent || !Number.isFinite(intent.height) || intent.height <= 0) return;
  // An initial card keeps its size through the first send, streaming and short answers.
  if (intent.content === null && !data.stepKind) return intent.height;
  // Earlier versions let a question alone grow without a ceiling. Keep the
  // saved height on restore, but apply the live limit on the next resize.
  if (resizing && data.question && !data.response && !data.stepKind
    && !(data.agentActivity ?? data.agentActivities?.[data.responseIndex])?.length) return;
  return intent.content === contentHeightKey(data) ? intent.height : undefined;
}

// Rendered content is a measurement, not graph data. Re-read it at each edit
// so wrapping, disclosure state and answer versions stay current.
const measures = new Map<string, ContentHeightMeasure>();

export function registerNodeContentHeightMeasure(nodeId: string, measure: ContentHeightMeasure): () => void {
  measures.set(nodeId, measure);
  return () => { if (measures.get(nodeId) === measure) measures.delete(nodeId); };
}

export function getNodeContentHeightLimit(nodeId: string, width?: number): number | undefined {
  const height = measures.get(nodeId)?.(width);
  return height !== undefined && Number.isFinite(height) && height > 0 ? height : undefined;
}

/** Full-detail height once both panes fit their own content without blank share. */
export function measureConversationContentHeight(root: HTMLElement | null, width?: number): number | undefined {
  if (!root?.isConnected || root.dataset.nodeDetailLevel !== 'full') return;
  const changeWidth = width !== undefined && Number.isFinite(width) && width > 0 && Math.abs(root.offsetWidth - width) > 1;
  const previousWidth = root.style.width;
  const legacyHeight = root.hasAttribute('data-short-reading') ? root.style.height : undefined;
  // Graph dimensions use the standard logical type size even when the current
  // viewport, including a restored viewport on first mount, reflows the text.
  // Restore both inputs before paint and the next resize observer delivery.
  root.dataset.measureContentHeight = '';
  try {
    if (changeWidth) root.style.width = `${width}px`;
    if (legacyHeight !== undefined) root.style.height = `${conversationMinHeight}px`;
    return readConversationContentHeight(root);
  } finally {
    if (changeWidth) root.style.width = previousWidth;
    if (legacyHeight !== undefined) root.style.height = legacyHeight;
    delete root.dataset.measureContentHeight;
  }
}

/** A standalone question has no split. Count its
 * actual rows and clipped prose without changing either scroll position. */
function readQuestionCardHeight(root: HTMLElement): number | undefined {
  const question = root.querySelector<HTMLElement>('.conversation-question-body > [data-conversation-question]');
  const body = question?.parentElement;
  const message = question?.querySelector<HTMLElement>('[data-conversation-user-message]');
  if (!body?.offsetHeight || !question || !message || body.querySelector('[data-branch-prompt-editor]')) return;
  const style = getComputedStyle(body);
  let height = root.offsetHeight - body.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  for (const child of body.children) {
    if (!(child instanceof HTMLElement)) continue;
    const row = getComputedStyle(child);
    height += child.offsetHeight + parseFloat(row.marginTop) + parseFloat(row.marginBottom);
  }
  // A sent attachment can make the question row scroll as well as the bubble.
  height += question.scrollHeight - question.clientHeight + message.scrollHeight - message.clientHeight;
  return Math.ceil(height);
}

function readConversationContentHeight(root: HTMLElement): number | undefined {
  const split = root.querySelector<HTMLElement>('[data-conversation-split="node"]');
  if (!split) return readQuestionCardHeight(root);
  const question = split.querySelector<HTMLElement>('[data-conversation-split-question]');
  const answer = split.querySelector<HTMLElement>('[data-conversation-split-answer]');
  const questionContent = question?.querySelector<HTMLElement>('.conversation-split-content');
  const answerContent = answer?.querySelector<HTMLElement>('.conversation-split-content');
  const divider = split.querySelector<HTMLElement>('[data-conversation-divider]');
  // During a React update the split can briefly have no layout yet. Its
  // zero height would make the entire card look like surrounding chrome.
  if (split.offsetHeight <= 0 || !question || !answer || !questionContent || !answerContent || !divider) return;
  // Measure content rather than pane scrollHeight, which is never smaller
  // than an already oversized viewport. offsetHeight stays in canvas units.
  const questionHeight = Math.max(questionContent.offsetHeight, questionContent.scrollHeight);
  const answerHeight = Math.max(answerContent.offsetHeight, answerContent.scrollHeight);
  const questionTools = split.querySelector<HTMLElement>('[data-split-question-tools]');
  const readingHeight = questionHeight + answerHeight + divider.offsetHeight + (questionTools?.offsetHeight ?? 0);
  let chromeHeight = root.offsetHeight - split.offsetHeight;
  // Expanded highlights may shrink before the reading area. Restore their
  // normal bounded height when computing the surrounding fixed sections.
  const highlights = root.querySelector<HTMLElement>('[data-node-highlights]');
  const list = highlights?.querySelector<HTMLElement>('.node-highlights-content:not([hidden])');
  if (list && highlights) {
    const maxHeight = parseFloat(getComputedStyle(list).maxHeight);
    const naturalHeight = Number.isFinite(maxHeight) ? Math.min(list.scrollHeight, maxHeight) : list.scrollHeight;
    chromeHeight += Math.max(0, naturalHeight - list.offsetHeight);
  }
  return Math.ceil(chromeHeight + readingHeight) + 1;
}
