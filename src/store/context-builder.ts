import type { Attachment, HighlightPrompt, HighlightPromptSnapshot, ThoughtNode } from '../types';
import { isRunnableKind } from '../types';
import { withoutInlineImageData } from '../lib/answer-assets';
import { runnableRecord } from '../lib/runnable-record';
import { documentCopyText, isEditableDocument } from '../lib/document-copy';
import type { ThoughtEdge } from '../types';
import { mindMapReferenceBlocks } from '../lib/mind-map-context';
import { isChapterRulerHandle, partitionContext, referenceRangeHandle, type ContextReference } from '../lib/graph';
import { isHighlightRulerHandle, linkedHighlight, referenceExcerpt, type OverviewRulerMark } from '../lib/overview-ruler';
import { attachmentContextKey } from '../lib/attachment-fingerprint';
import { isHtmlFile } from '../lib/html-file';
import { isNotebook, notebookContext, notebookForAgent } from '../lib/notebook';
import { forwardedThinking, isToolStep } from '../lib/turn-insight';
import { countTokens } from '../utils';
import { conversationHighlights, tagHighlights, visibleHighlights } from '../lib/highlight-match';
import { highlightPromptFor, recordedHighlightPrompt } from '../lib/highlight-prompt';
import { activeAgentActivity, canonicalQuestionPassages } from '../lib/question-passages';
import type { ContextMessage, ImageAttachment } from '../lib/api';
import { shownGuidance, type PromptGuidance } from '../lib/prompt-queue/canvas-data';

// Build the prompt from the layered context partition (lib/graph.ts).
// The order rule, in one sentence: materials → reference blocks → the live
// conversation in chain order → the current question last. Continuations
// and bidirectional edges supply full turns. References become fenced [Reference]
// blocks containing the source turn only; content nodes are
// identity-prefixed material blocks. Highlight filters and archive
// can reduce a node's contribution; collapse and display summaries cannot.
// This ordering is deliberately independent of edge creation
// history: the same graph always produces the same prompt.
/** Where one context message came from — parallel to `messages`. The
 *  bundle compiler turns these into per-item provenance; nothing else
 *  needs them, so they ride as a separate array instead of widening the
 *  wire format. */
export interface MessageSource {
  layer: 'system' | 'material' | 'reference' | 'chain';
  nodeId?: string;
  attachmentId?: string;
  /** a message several attachments render into together (a turn's
   *  execution record): every one of them, attachmentId being the first */
  attachmentIds?: string[];
  /** Source node of a single-node reference or root of a whole graph. */
  refSourceId?: string;
  /** Identity of the selected heading in the referenced node, including its source. */
  chapterHandle?: string;
  highlightHandle?: string;
  part?: 'attachment' | 'question' | 'response' | 'reference' | 'highlight';
}

interface BuildContextResult {
  /** Only the target turn's instruction, never one inherited from history. */
  highlightPrompt?: HighlightPromptSnapshot;
  messages: ContextMessage[];
  images: ImageAttachment[];
  /** Token weight per layer — lets the preview show composition honestly. */
  layerTokens: { material: number; reference: number; chain: number };
  /** Provenance, parallel to `messages` (same length, same order). */
  sources: MessageSource[];
  /** Provenance, parallel to `images`. */
  imageSources: { nodeId: string; attachmentId: string }[];
}

/** One-line handle for a node inside block headers and trails. */
function nodeTitle(node: ThoughtNode): string {
  const question = node.data.highlightMode === 'filter' ? renderTurnPart(node, 'question') : node.data.question;
  const q = question.replace(/\s+/g, ' ').trim();
  return q.length > 60 ? `${q.slice(0, 60)}…` : q;
}

/** Preserve the exact source locator even when a custom instruction includes the passage inline. */
function branchFocus(node: ThoughtNode, mark: OverviewRulerMark, prompt: HighlightPrompt): string {
  const file = node.data.attachments?.find(attachment => attachment.id === mark.attachmentId);
  const material = node.data.stepKind === 'markdown' || node.data.stepKind === 'link';
  const part = mark.guidanceId ? 'follow-up instruction' : mark.source ?? 'answer';
  const selection = {
    selected: mark.text, source: file?.name ?? (material ? 'material' : part), page: mark.page,
    occurrence: mark.nearby && mark.occurrence !== undefined ? mark.occurrence + 1 : undefined,
    ...(node.data.highlightMode === 'tag' && mark.nearby),
  };
  const instruction = typeof prompt === 'string' ? prompt : prompt.before + mark.text + prompt.after;
  return `[Branch focus] ${instruction}\n${JSON.stringify(selection)}`;
}

/** Apply the node's highlight mode to the marked speaker's own text. */
function renderTurnPart(node: ThoughtNode, part: 'question' | 'response', guidance?: PromptGuidance): string {
  const mode = node.data.highlightMode || 'off';
  const source = guidance?.text ?? node.data[part];
  const original = part === 'response' && source ? withoutInlineImageData(source) : source;
  if (!original || mode === 'off') return original;
  const highlights = visibleHighlights(node.data);
  if (!highlights.length) return original;
  const parts = part === 'question' && !guidance
    ? canonicalQuestionPassages(original, activeAgentActivity(node.data))
    : [{ text: original, guidanceId: guidance?.id }];
  const passages = parts.map(({ text, guidanceId }) => ({ text, marks: conversationHighlights(highlights, part, guidanceId) }));
  if (mode === 'filter') {
    const selected = new Set(passages.flatMap(segment => segment.marks.map(mark => mark.text)));
    return selected.size ? [...selected].join('\n\n') : original;
  }
  return passages.map(segment => tagHighlights(segment.text, segment.marks)).join('\n\n');
}

/** Q/A of one node inside a reference block — always full text (collapse
    is a view state and never changes what flows). */
function transcriptLines(node: ThoughtNode): string[] {
  const lines: string[] = [];
  if (node.data.question) lines.push(`Q: ${renderTurnPart(node, 'question')}`);
  for (const guidance of shownGuidance(node.data)) {
    for (const file of guidance.attachments) lines.push(`[File: ${file.name}]`);
    if (guidance.text) lines.push(`Q: ${renderTurnPart(node, 'question', guidance)}`);
  }
  const a = renderTurnPart(node, 'response');
  if (a) lines.push(`A: ${a}`);
  return lines;
}

/** The full text of one dashed-edge reference block. Exported so the edge
    chip and the follow-up preview can price a reference without drift. */
export function referenceBlockContent(
  ref: Pick<ContextReference, 'source'> & Partial<ContextReference>,
  excludedAttachmentIds?: ReadonlySet<string>,
  explicitContextOnly = false,
  includedAttachmentIds?: ReadonlySet<string>,
): string {
  if (ref.edge && (ref.rangeHandle || referenceRangeHandle(ref.edge))) {
    const text = referenceExcerpt({ ...ref, edge: ref.edge }, excludedAttachmentIds, explicitContextOnly, includedAttachmentIds);
    if (!text) return '';
    const prompt = ref.edge.data?.highlightPrompt;
    const handle = ref.rangeHandle ?? referenceRangeHandle(ref.edge);
    const content = isChapterRulerHandle(handle) && prompt
      ? typeof prompt === 'string' ? text + '\n' + prompt : prompt.before + text + prompt.after
      : text;
    return `[Reference]\n${content}`;
  }
  const lines: string[] = [`[Reference: ${nodeTitle(ref.source)}]`];
  if (isRunnableKind(ref.source.data.stepKind)) lines.push(runnableRecord(ref.source.data));
  else lines.push(...transcriptLines(ref.source));
  return lines.join('\n');
}

// An imported agent turn keeps each tool step as an attachment reading
// `[call] <arguments>\n[result]\n<output>` (adapters/shared.ts). Sent in
// that shape, the steps read as a transcript to continue: a model without
// tools writes the next call as text (DeepSeek's DSML, other models' XML)
// or copies the shape with results it never saw (#74). One fenced record
// per turn says what the steps were — already run, elsewhere — and keeps
// every output, so nothing the turn learned is lost.
// The header has to SAY there are no tools: measured on real sessions
// (2026-10-19), a header that left it open ("use your own tools if you
// have them") still drew written calls; this wording drew none. An agent
// does have tools, and a request that declares search tools has those, so
// such requests carry their own header instead (recordsForAgent /
// recordsWithTools, applied where the route is known).
const RECORD_HEADER = '[Execution record — an earlier agent turn already ran these tools in its own session. This is a log of what happened there, kept for reference; this conversation has no tools. If the question needs something run or checked, say what to run and why; do not write tool calls, and do not state results you have not seen in the context.]';
const AGENT_RECORD_HEADER = '[Execution record — an earlier agent turn already ran these tools in its own session. This is a log of what happened there, kept for reference, not a pending call.]';
const TOOLS_RECORD_HEADER = '[Execution record — an earlier agent turn already ran these tools in its own session. This is a log of what happened there, kept for reference. This conversation cannot run commands or read files; its only tools are the ones declared with this request. If the question needs something run or checked, say what to run and why; do not write calls to tools that are not declared, and do not state results you have not seen in the context.]';

const withRecordHeader = (messages: ContextMessage[], header: string): ContextMessage[] =>
  messages.map((m) => (m.role === 'user' && m.content.startsWith(RECORD_HEADER)
    ? { ...m, content: header + m.content.slice(RECORD_HEADER.length) }
    : m));

/** The same context for an agent request: records keep their contents and
 *  drop the no-tools sentence, which would be false there (a notebook's
 *  saved outputs likewise drop their no-run sentence). */
export const recordsForAgent = (messages: ContextMessage[]): ContextMessage[] => withRecordHeader(messages, AGENT_RECORD_HEADER).map(notebookForAgent);

/** The same context for a request that declares tools (web or scholarly
 *  search, MCP): the records say which tools this conversation lacks
 *  instead of claiming it has none. */
export const recordsWithTools = (messages: ContextMessage[]): ContextMessage[] => withRecordHeader(messages, TOOLS_RECORD_HEADER);

const isToolRecord = (att: Attachment): boolean => att.name.startsWith('tool: ') && att.content.startsWith('[call]');

/** A tool call's arguments as one readable line: the field that says what
 *  ran (command, queries, path, url), else key=value pairs. */
function recordArgs(call: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(call); } catch { /* truncated or not JSON: the text as recorded */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return call.trim();
  const j = parsed as Record<string, unknown>;
  const main = j.command ?? j.cmd ?? (Array.isArray(j.queries) ? j.queries.join(' | ') : undefined) ?? j.query ?? j.path ?? j.file_path ?? j.url ?? j.pattern;
  const args = typeof main === 'string'
    ? main
    : Object.entries(j).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
  return args.trim();
}

const indent = (s: string, n: number) => s.split('\n').map((l) => ' '.repeat(n) + l).join('\n');

function recordItem(att: Attachment): string {
  const body = att.content.slice('[call]'.length).replace(/^ /, '');
  const cut = body.indexOf('\n[result]\n');
  const call = cut >= 0 ? body.slice(0, cut) : body;
  const result = (cut >= 0 ? body.slice(cut + '\n[result]\n'.length) : '').trimEnd() || '(no output)';
  const args = recordArgs(call);
  const head = `- ${att.name.slice('tool: '.length)}:`;
  // a script or heredoc keeps its lines; a one-liner stays on the item line
  return `${args.includes('\n') ? `${head}\n${indent(args, 4)}` : `${head} ${args}`}\n  result:\n${indent(result, 4)}`;
}

/** Deterministic fingerprint of an assembled context — recorded on each
    generation (provenance seed for the staleness pass). */
export function hashContext(messages: ContextMessage[], images: ImageAttachment[] = []): string {
  const s = JSON.stringify(messages) + `#img:${images.map((i) => i.data.length).join(',')}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Fingerprint of everything a node's answer DEPENDS ON — its upstream
 * (materials, references, ancestor turns), with the node's own content
 * blanked out. Recorded at generation time; when the live fingerprint
 * drifts from the recorded one, the answer is STALE: it was written
 * against upstream content that no longer exists.
 */
export function upstreamFingerprint(nodeId: string, nodes: ThoughtNode[], edges: ThoughtEdge[]): string {
  return hashContext(fingerprintContext(nodeId, nodes, edges).hashMessages);
}

function fingerprintContext(nodeId: string, nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  // Fingerprints track CONTENT and STRUCTURE, never the compression view:
  // collapse state and auto-generated summaries are normalized away, so a
  // background summary arriving (or a card being folded) never fakes an
  // "upstream changed" signal downstream.
  const normalized = nodes.map((n) => ({
    ...n,
    data: {
      ...n.data,
      isCollapsed: false,
      summary: undefined,
      summaries: undefined,
      summaryTypes: undefined,
      generatedBy: undefined,
      // Blanking a completed answer must not turn its saved instruction into a new request.
      ...(n.id === nodeId ? { question: '', response: '', attachments: [],
        liveHighlightPrompt: recordedHighlightPrompt(n.data) } : {}),
    },
  }));
  // tool steps hash in the shape they had before the execution record:
  // a fingerprint tracks content, and a new rendering of the same steps
  // must not mark every answer below an imported turn as stale
  const { messages, sources } = compileContext(nodeId, normalized, edges, 'raw');
  const markdownIds = new Set(nodes.filter(n => n.data.stepKind === 'markdown').map(n => n.id));
  // Historical fingerprints include this material tag. Change only the
  // compiler's tag for the hash, keeping author text and display copies intact.
  const hashMessages = messages.map((message, index) => {
    const source = sources[index];
    if (source.layer === 'material' && source.part === 'question' && source.nodeId && markdownIds.has(source.nodeId)) {
      return { ...message, content: '[Note]\n' + message.content.slice('[Markdown]\n'.length) };
    }
    return message;
  });
  return { messages, sources, hashMessages };
}

export interface UpstreamPart { h: string; head: string; text: string }
const djb2 = (s: string): string => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
/** What each upstream node contributes to this node's context, as a hash,
 *  an opening excerpt and the full text: recorded (without the text) at
 *  generation time, compared later so a judge can weigh the change. */
export function upstreamParts(nodeId: string, nodes: ThoughtNode[], edges: ThoughtEdge[]): Record<string, UpstreamPart> {
  const { messages, sources, hashMessages } = fingerprintContext(nodeId, nodes, edges);
  const byNode = new Map<string, number[]>();
  sources.forEach((source, i) => {
    const uid = source.nodeId ?? source.refSourceId;
    if (!uid || uid === nodeId) return;
    const list = byNode.get(uid) ?? [];
    list.push(i); byNode.set(uid, list);
  });
  const out: Record<string, UpstreamPart> = {};
  for (const [uid, indices] of byNode) {
    const text = indices.map(i => messages[i].content).join('\n');
    const h = djb2(indices.map(i => hashMessages[i].content).join('\n'));
    out[uid] = { h, head: text.replace(/\s+/g, ' ').slice(0, 240), text };
  }
  return out;
}
export const recordParts = (parts: Record<string, UpstreamPart>): Record<string, { h: string; head: string }> => Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, { h: v.h, head: v.head }]));

const STALE_MARK = '[Stale: this answer was written against an earlier version of its upstream]';

export function buildContext(
  nodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  excludedAttachmentIds?: string[],
  includedAttachmentIds?: string[],
  /** Nodes whose stored answers predate upstream changes: their responses
      enter downstream context with an explicit stale mark, so the
      transcript never silently contradicts itself. */
  staleIds?: ReadonlySet<string> | string[],
  explicitContextOnly = false,
): BuildContextResult {
  return compileContext(nodeId, nodes, edges, 'record', excludedAttachmentIds, includedAttachmentIds, staleIds, explicitContextOnly);
}

/** Rebuild a question from its inputs. The target's tool records are outputs
 * of earlier answers, even when enabled for downstream turns. Keep its files
 * and incoming selections, and never follow a reference back to the target. */
export function buildQuestionContext(
  target: ThoughtNode,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  staleIds: ReadonlySet<string> | string[],
  explicitContextOnly: boolean,
): BuildContextResult {
  const { id, data } = target;
  const inputs = nodes.map(node => node.id === id ? {
    ...node, data: { ...data, question: '', response: '', liveHighlightPrompt: undefined,
      attachments: data.attachments?.filter(file => !isToolStep(file)) },
  } : node);
  // The graph walk rejects return paths while retaining the reverse input
  // of a bidirectional edge stored with the current turn as its source.
  return buildContext(id, inputs, edges,
    data.excludedAttachmentIds, data.includedAttachmentIds, staleIds, explicitContextOnly);
}

/** Compile every incoming edge of a newly created turn, including @-mention
 *  references. The caller appends that turn's own question and attachments. */
export function buildIncomingContext(
  nodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  excludedAttachmentIds?: string[],
  includedAttachmentIds?: string[],
  staleIds?: ReadonlySet<string> | string[],
  explicitContextOnly = false,
): BuildContextResult {
  const upstreamNodes = nodes.map((node) => node.id === nodeId ? {
    ...node, data: { ...node.data, question: '', response: '', attachments: [] },
  } : node);
  return buildContext(nodeId, upstreamNodes, edges, excludedAttachmentIds, includedAttachmentIds, staleIds, explicitContextOnly);
}

/** buildContext with the tool-step rendering chosen: 'record' is what a
 *  model receives; 'raw' is the pre-record shape the fingerprints hash. */
function compileContext(
  nodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  toolSteps: 'record' | 'raw',
  excludedAttachmentIds?: string[],
  includedAttachmentIds?: string[],
  staleIds?: ReadonlySet<string> | string[],
  explicitContextOnly = false,
): BuildContextResult {
  const messages: ContextMessage[] = [];
  const targetPrompts = new Map<string, HighlightPrompt>();
  let hasOverride = false;
  const images: ImageAttachment[] = [];
  const sources: MessageSource[] = [];
  const imageSources: { nodeId: string; attachmentId: string }[] = [];
  const layerTokens = { material: 0, reference: 0, chain: 0 };
  let layerStart = 0;
  const closeLayer = (layer: keyof typeof layerTokens) => {
    for (let i = layerStart; i < messages.length; i++) layerTokens[layer] += countTokens(messages[i].content);
    layerStart = messages.length;
  };
  const staleSet = staleIds instanceof Set ? staleIds : new Set(staleIds ?? []);
  const { materials, references, mainline } = partitionContext(nodeId, nodes, edges);

  // Propagate excludedAttachmentIds from every attachment-carrying layer
  const excludeSet = new Set<string>(excludedAttachmentIds || []);
  const includeOverrides = new Set<string>(includedAttachmentIds || []);
  for (const node of [...materials, ...mainline]) {
    for (const exId of (node.data.excludedAttachmentIds || [])) {
      if (!includeOverrides.has(exId) || node.data.attachments?.some(att => att.id === exId && isToolStep(att))) excludeSet.add(exId);
    }
  }
  const seenAttachmentFingerprints = new Set<string>();

  const pushAttachments = (node: ThoughtNode, layer: 'material' | 'chain', files = node.data.attachments ?? []) => {
    const attSource = (att: { id: string }): MessageSource => ({ layer, nodeId: node.id, attachmentId: att.id, part: 'attachment' });
    const records: Attachment[] = [];
    for (const att of files) {
      // An excluded record contributes nothing, including paths and file names.
      if (excludeSet.has(att.id) || (explicitContextOnly && isToolStep(att))) continue;
      const fp = attachmentContextKey(att);
      if (seenAttachmentFingerprints.has(fp)) continue;
      if (att.opaqueFile) {
        if (att.extractedText) {
          seenAttachmentFingerprints.add(fp);
          messages.push({ role: 'user', content: '[File: ' + att.name + ']\n' + att.extractedText });
          sources.push(attSource(att));
        }
        continue;
      }
      seenAttachmentFingerprints.add(fp);
      if (att.type.startsWith('image/')) {
        // Dual channel like PDFs: the auto-extracted companion text is an
        // index of the image (cheap, works for text-only models); the image
        // itself still flows unless the user switched it to text-only
        if (att.extractedText) {
          messages.push({ role: 'user', content: `[Image: ${att.name}]\n${att.extractedText}` });
          sources.push(attSource(att));
        }
        if (att.renderMode !== 'text-only') {
          images.push({ data: att.content, mimeType: att.type, ...(att.extractedText?.trim() ? { hasCompanion: true } : {}) });
          imageSources.push({ nodeId: node.id, attachmentId: att.id });
        }
      } else if (isEditableDocument(att)) {
        // Documents use the saved working copy (or extraction) as model text. PDF page images never
        // flow into generation — sending one per page trips provider image
        // limits (Zhipu 1210) exactly on small PDFs; pages exist for the
        // reader and its per-page Recognize, which writes better text here.
        const body = documentCopyText(att);
        const label = att.type === 'application/pdf' ? 'PDF' : 'File';
        if (body || att.editedText !== undefined) {
          messages.push({ role: 'user', content: `[${label}: ${att.name}]\n${body}` });
        } else {
          messages.push({ role: 'user', content: att.type === 'application/pdf'
            ? `[PDF: ${att.name} — no extracted text yet (scanned or still extracting). The reader's Recognize can turn its pages into readable text.]`
            : `[File: ${att.name} — no extracted text yet]` });
        }
        sources.push(attSource(att));
      } else if (isHtmlFile(att)) {
        // HTML: the extracted Markdown IS the model channel — raw source
        // (tags, styles, boilerplate) never enters context
        const body = att.extractedText?.trim();
        messages.push({
          role: 'user',
          content: body
            ? `[File: ${att.name}]\n${body}`
            : `[File: ${att.name} — HTML with no extractable text yet]`,
        });
        sources.push(attSource(att));
      } else if (isNotebook(att)) {
        // Notebook: the converted cells are the model channel, the saved
        // outputs framed as the author's record (lib/notebook.ts); the
        // figures ride the image channel unless switched to text only, and
        // their [figure N] lines stand in for a model that cannot see
        messages.push({ role: 'user', content: notebookContext(att) });
        sources.push(attSource(att));
        if (att.renderMode !== 'text-only') {
          for (const f of att.figures ?? []) {
            images.push({ data: f.data, mimeType: f.mimeType, hasCompanion: true });
            imageSources.push({ nodeId: node.id, attachmentId: att.id });
          }
        }
      } else if (toolSteps === 'record' && isToolRecord(att)) {
        records.push(att);
      } else {
        messages.push({ role: 'user', content: `[File: ${att.name}]\n${att.content}` });
        sources.push(attSource(att));
      }
    }
    if (records.length > 0) {
      messages.push({ role: 'user', content: `${RECORD_HEADER}\n${records.map(recordItem).join('\n')}` });
      sources.push({ ...attSource(records[0]), attachmentIds: records.map((a) => a.id) });
    }
  };

  // ── L1a: materials — canvas content with its identity prefix. Link
  // snapshots carry source + capture date (web content drifts, and fetched
  // text is an injection surface — keep it clearly fenced).
  for (const node of materials) {
    if (node.data.archived) continue;
    pushAttachments(node, 'material');
    if (node.data.question) {
      const content = node.data.stepKind === 'markdown'
        ? `[Markdown]\n${node.data.question}`
        : node.data.stepKind === 'link'
          ? `[Link snapshot: ${node.data.linkUrl ?? ''} @ ${(node.data.linkFetchedAt ?? '').slice(0, 10)}]\n${node.data.question}`
          : node.data.question;
      messages.push({ role: 'user', content });
      sources.push({ layer: 'material', nodeId: node.id, part: 'question' });
    }
  }

  closeLayer('material');

  // ── L1b: ordinary reference edges and explicit whole-graph references
  for (const ref of references) {
    if (ref.source.data.archived) continue;
    const content = referenceBlockContent(ref, excludeSet, explicitContextOnly, includeOverrides);
    if (!content) continue;
    messages.push({ role: 'user', content });
    const handle = ref.rangeHandle;
    sources.push({ layer: 'reference', refSourceId: ref.source.id, part: 'reference',
      ...(handle && (isChapterRulerHandle(handle) ? { chapterHandle: handle } : { highlightHandle: handle })) });
  }

  const target = nodes.find(n => n.id === nodeId);
  if (target && !target.data.stepKind && !target.data.archived) {
    for (const block of mindMapReferenceBlocks(target.data.graphReferenceIds, nodes, edges)) {
      messages.push({ role: 'user', content: block.content });
      sources.push({ layer: 'reference', refSourceId: block.id, part: 'reference' });
    }
  }
  closeLayer('reference');

  // Several ticks may feed one question even when their source turn is
  // deduplicated. Keep each selection beside its own question during replay.
  const highlightEdges = new Map<string, ThoughtEdge[]>();
  for (const edge of edges) {
    if (edge.source === nodeId || edge.data?.highlightHandle || !isHighlightRulerHandle(edge.sourceHandle)) continue;
    const incoming = highlightEdges.get(edge.target) ?? [];
    incoming.push(edge);
    highlightEdges.set(edge.target, incoming);
  }
  const focusSources = new Map<string, ThoughtNode>();
  if (highlightEdges.size) {
    for (const source of [...materials, ...mainline]) focusSources.set(source.id, source);
    for (const ref of references) if (!ref.rangeHandle) focusSources.set(ref.source.id, ref.source);
  }

  // ── L2: the conversation — full turns, current node last.
  // Collapse is PURELY visual: these links always pass full text
  // (One Rule without asterisks). Budget control lives in the explicit
  // dials — archive, highlight filter, single-node references.
  const discussionRoots = mainline.at(-1)?.data.sideChatMember
    ? new Map(edges.filter(e => e.hidden && e.data?.sideDiscussionRoot).map(e => [e.target, e.data?.sideOrigin]))
    : undefined;
  for (const node of mainline) {
    // Archived = pruned-but-kept: contributes NOTHING to context (the walk
    // itself already passed through it, so descendants keep their ancestry)
    if (node.data.archived) continue;
    const origin = discussionRoots?.get(node.id);
    if (origin && (origin.question || origin.quote)) {
      messages.push({ role: 'user', content: '[Discussion source]\n' + [origin.question, origin.quote].filter(Boolean).join('\n') });
      sources.push({ layer: 'chain', nodeId: node.id, part: 'question' });
    }
    pushAttachments(node, 'chain');
    if (isRunnableKind(node.data.stepKind)) {
      messages.push({ role: 'user', content: runnableRecord(node.data) });
      sources.push({ layer: 'chain', nodeId: node.id, part: node.data.runResult ? 'response' : 'question' });
      continue;
    }
    const incoming = highlightEdges.get(node.id) ?? [];
    if (incoming.length > 1) incoming.sort((a, b) =>
      (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
    for (const edge of incoming) {
      const source = focusSources.get(edge.source);
      if (!source) continue;
      const mark = linkedHighlight(source.data, edge);
      if (!mark && node.data.sideChatMember && edge.hidden && edge.data?.sideRevised && edge.data.sideOrigin?.quote) {
        messages.push({ role: 'user', content: '[Original passage]\n' + edge.data.sideOrigin.quote });
        sources.push({ layer: 'chain', nodeId: source.id, part: 'question' });
      }
      if (!mark) continue;
      if (mark.attachmentId && (excludeSet.has(mark.attachmentId)
        || !sources.some(item => item.nodeId === source.id && item.attachmentId === mark.attachmentId))) continue;
      const prompt = highlightPromptFor(node.data, edge);
      if (node.id === nodeId) {
        targetPrompts.set(edge.id, prompt);
        if (edge.data?.highlightPrompt) hasOverride = true;
      }
      messages.push({ role: 'user', content: branchFocus(source, mark, prompt) });
      sources.push({ layer: 'chain', nodeId: source.id, part: 'highlight', highlightHandle: mark.id });
    }
    if (node.data.question) {
      messages.push({ role: 'user', content: renderTurnPart(node, 'question') });
      sources.push({ layer: 'chain', nodeId: node.id, part: 'question' });
    }
    if (node.id !== nodeId && node.data.promptGuidance?.length) for (const guidance of shownGuidance(node.data)) {
      pushAttachments(node, 'chain', guidance.attachments);
      if (guidance.text) {
        messages.push({ role: 'user', content: renderTurnPart(node, 'question', guidance) });
        sources.push({ layer: 'chain', nodeId: node.id, part: 'question' });
      }
    }
    if (node.data.response) {
      // Keep the selected thinking with its answer in a single assistant turn.
      // A reference, a live stream and the target's own answer stay separate.
      const thinking = !explicitContextOnly && node.id !== nodeId && forwardedThinking(node.data);
      const answer = renderTurnPart(node, 'response');
      // The staleness judge and saved excerpts only need to know that the text changed.
      const rendered = !thinking ? answer : toolSteps === 'raw'
        ? `[Recorded thinking: ${djb2(thinking)}]\n${answer}`
        : `[Recorded thinking]\n${thinking}\n\n[Answer]\n${answer}`;
      messages.push({ role: 'assistant', content: !explicitContextOnly && staleSet.has(node.id) ? `${STALE_MARK}\n${rendered}` : rendered });
      sources.push({ layer: 'chain', nodeId: node.id, part: 'response' });
    }
  }

  closeLayer('chain');

  // Freeze every input, including inherited ones, when one turn mixes several prompts.
  const first = targetPrompts.values().next().value;
  const highlightPrompt = hasOverride || typeof first === 'object' ? Object.fromEntries(targetPrompts) : first;
  return { messages: messages.map((message, i) => ({ ...message, canvasSource: sources[i] })), images: images.map((image, i) => ({ ...image, canvasSource: imageSources[i] })), layerTokens, sources, imageSources, highlightPrompt };
}
