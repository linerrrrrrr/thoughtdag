import type { Attachment, ThoughtNode, ThoughtEdge } from '../types';
import { buildContext, type MessageSource } from '../store/context-builder';
import { forwardedThinking } from './turn-insight';
import { attachmentFingerprint } from './attachment-fingerprint';
import { visibleHighlights } from './highlight-match';
import { shownGuidance } from './prompt-queue/canvas-data';
import { countTokens } from '../utils';
import { isNotebook } from './notebook';
import { documentCopyText, isEditableDocument } from './document-copy';
import { carriesContext, chapterReferenceHandle, isBidirectionalEdge, referenceRangeHandle } from './graph';
import { linkedHighlight } from './overview-ruler';
import { DEFAULT_HIGHLIGHT_PROMPT, highlightPromptFor } from './highlight-prompt';

// Context Bundle v0 — the compiler's portable output: what the target model
// should see next, and where every piece came from. This file is the
// PROPOSAL made runnable (protocol/context-bundle/v0/); field names track
// the handoff draft and stay unstable until fixtures freeze them.
//
// The one law of this module: it never assembles context itself. It wraps
// buildContext — the product's single source of truth — and adds identity,
// provenance and hashes. If the bundle and the will-send preview ever
// disagree, that is a bug here, not two truths.
//
// Determinism contract (the v0 acceptance test): the same graph snapshot
// with the same compile options produces byte-identical output. Everything
// volatile (timestamps) is injected, and the bundle id derives from the
// content hash.

export interface BundleCompileOptions {
  /** Injected clock — REQUIRED for determinism (never Date.now() here). */
  now: string;
  projectId?: string;
  /** Free-text task statement; defaults to the target node's question. */
  task?: string;
  language?: string;
  staleIds?: ReadonlySet<string> | string[];
  preferredModel?: string | null;
}

export interface BundleMessageItem {
  id: string;
  kind: 'message';
  role: 'system' | 'user' | 'assistant';
  content: { type: 'text'; text: string }[];
  source: {
    layer: MessageSource['layer'];
    part?: MessageSource['part'];
    node_id?: string;
    attachment_id?: string;
  };
  selection: { mode: 'full'; reason: string } | { mode: 'section'; reason: string; source_handle: string };
}

export interface BundleMaterial {
  id: string;
  kind: 'image' | 'document';
  name: string;
  mime_type: string;
  size: number;
  /** v0 honesty: this is the app's dedup fingerprint (name|size|head), NOT
      a cryptographic digest of the payload — vaulted content may not be in
      memory at compile time. A later version can upgrade to sha256. */
  fingerprint: string;
  model_projection: { mode: 'extracted_text' | 'pixels' | 'extracted_text+pixels' | 'placeholder' };
  source: { node_id: string };
}

export interface ContextBundle {
  format: 'thoughtdag.context-bundle';
  version: 0;
  id: string;
  created_at: string;
  graph: { project_id: string | null; snapshot_hash: string; target_node_id: string };
  intent: { task: string; language: string | null };
  context: {
    messages: BundleMessageItem[];
    materials: BundleMaterial[];
    references: { source_node_id: string }[];
  };
  execution_hints: {
    preferred_model: string | null;
    required_tools: string[];
    required_mcp_servers: string[];
  };
  budget: { estimated_tokens: number; limit: number | null; truncation: 'none' };
  provenance: {
    source_runs: string[];
    compiler: { name: 'thoughtdag'; adapter_id: null };
  };
  integrity: { content_hash: string };
}

/** JSON with recursively sorted object keys — the canonical form every
 *  hash in this module is computed over. Arrays keep their order (order IS
 *  meaning for context). */
export function canonicalStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = sort(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

/** sha256 as lowercase hex. globalThis.crypto.subtle exists in every
 *  browser and Node ≥ 18 — one implementation, both worlds. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function attachmentSnapshot(a: Attachment) {
  return {
    id: a.id, name: a.name, type: a.type, fingerprint: attachmentFingerprint(a),
    extractedText: a.extractedText, editedText: a.editedText, editedHtml: a.editedHtml,
    editedDocxRevision: a.editedDocxRevision, renderMode: a.renderMode,
  };
}

function instructionSnapshot({ data }: ThoughtNode) {
  const records = shownGuidance(data);
  return records.length ? records.map(record => ({
    text: record.text, attachments: record.attachments.map(attachmentSnapshot),
  })) : undefined;
}

function highlightSnapshot({ data }: ThoughtNode) {
  if (data.highlightMode !== 'tag' && data.highlightMode !== 'filter') return;
  const marks = visibleHighlights(data).filter(mark => !mark.attachmentId);
  return marks.length ? marks.map(({ source, text, codeBlock, guidanceId }) =>
    source || codeBlock || guidanceId ? { source, text, codeBlock, guidanceId } : text) : undefined;
}

/** The SEMANTIC snapshot of a graph: everything that can change what a
 *  model sees, nothing that can't. Positions, sizes, collapse and other
 *  view states are deliberately absent — moving a card is not a new
 *  thought. */
export function semanticSnapshot(nodes: ThoughtNode[], edges: ThoughtEdge[]): unknown {
  const nodePart = [...nodes]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((n) => ({
      id: n.id,
      stepKind: n.data.stepKind,
      mindMap: n.data.mindMap ? true : undefined,
      graphReferenceIds: n.data.graphReferenceIds,
      question: n.data.question,
      response: n.data.response,
      thinking: forwardedThinking(n.data),
      lastRun: n.data.runResult && {
        source: n.data.runResult.source, status: n.data.runResult.status, exitCode: n.data.runResult.exitCode,
      },
      archived: n.data.archived || undefined,
      highlightMode: n.data.highlightMode !== 'off' ? n.data.highlightMode : undefined,
      // Reading-only marks cannot change context identity or invalidate downstream work.
      highlights: highlightSnapshot(n),
      promptGuidance: instructionSnapshot(n),
      linkUrl: n.data.linkUrl,
      linkFetchedAt: n.data.linkFetchedAt,
      excludedAttachmentIds: (n.data.excludedAttachmentIds as string[] | undefined)?.length
        ? n.data.excludedAttachmentIds : undefined,
      attachments: (n.data.attachments ?? []).map(attachmentSnapshot),
    }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edgePart = edges.filter(carriesContext)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((e) => {
      const source = byId.get(e.source)?.data;
      const target = byId.get(e.target);
      const range = referenceRangeHandle(e, target);
      const chapterHandle = chapterReferenceHandle(e);
      const highlightHandle = chapterHandle ? undefined : range ?? (source && linkedHighlight(source, e)?.id);
      const prompt = !range && highlightHandle && target ? highlightPromptFor(target.data, e) : undefined;
      return {
        source: e.source,
        target: e.target,
        isCrossLink: e.data?.isCrossLink || undefined,
        graphBranch: e.data?.mindMap || undefined,
        graphLabel: e.data?.mindMap ? e.data.label : undefined,
        isBidirectional: isBidirectionalEdge(e) || undefined,
        contextOrder: e.data?.contextOrder,
        reverseContextOrder: isBidirectionalEdge(e) ? e.data?.reverseContextOrder : undefined,
        chapterHandle,
        highlightHandle,
        highlightPrompt: prompt !== DEFAULT_HIGHLIGHT_PROMPT ? prompt : undefined,
      };
    });
  return { nodes: nodePart, edges: edgePart };
}

export async function graphSnapshotHash(nodes: ThoughtNode[], edges: ThoughtEdge[]): Promise<string> {
  return `sha256:${await sha256Hex(canonicalStringify(semanticSnapshot(nodes, edges)))}`;
}

function projectionMode(att: Attachment): BundleMaterial['model_projection']['mode'] {
  if (isEditableDocument(att)) return documentCopyText(att).trim() || att.editedText !== undefined ? 'extracted_text' : 'placeholder';
  // a notebook's figures ride beside its converted cells, like an image beside its companion
  if (isNotebook(att) && att.figures?.length && att.renderMode !== 'text-only') return 'extracted_text+pixels';
  if (att.type.startsWith('image/')) {
    const pixels = att.renderMode !== 'text-only';
    const text = !!att.extractedText?.trim();
    return pixels && text ? 'extracted_text+pixels' : pixels ? 'pixels' : text ? 'extracted_text' : 'placeholder';
  }
  return att.extractedText?.trim() || att.type.startsWith('text/') ? 'extracted_text' : 'placeholder';
}

/** Compile the next-turn input for `targetNodeId` into a Context Bundle.
 *  Wraps buildContext; adds provenance, materials, hashes, identity. */
export async function compileContextBundle(
  targetNodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  opts: BundleCompileOptions,
): Promise<ContextBundle> {
  const built = buildContext(targetNodeId, nodes, edges, undefined, undefined, opts.staleIds);
  const target = nodes.find((n) => n.id === targetNodeId);

  const messages: BundleMessageItem[] = built.messages.map((m, i) => {
    const src = built.sources[i] ?? { layer: 'chain' as const };
    return {
      id: `item_${String(i + 1).padStart(3, '0')}`,
      kind: 'message',
      role: m.role,
      content: [{ type: 'text', text: m.content }],
      source: {
        layer: src.layer,
        part: src.part,
        node_id: src.nodeId ?? src.refSourceId,
        attachment_id: src.attachmentId,
      },
      selection: src.chapterHandle
        ? { mode: 'section', reason: 'heading-reference', source_handle: src.chapterHandle }
        : src.highlightHandle
          ? { mode: 'section', reason: src.layer === 'reference' ? 'highlight-reference' : 'branch-highlight', source_handle: src.highlightHandle }
          : { mode: 'full', reason: `structural-${src.layer}` },
    };
  });

  // Materials: every attachment that reached the model channel (text
  // message and/or pixels), deduped by attachment id.
  const byAttachment = new Map<string, BundleMaterial>();
  const collect = (nodeId: string | undefined, attachmentId: string | undefined) => {
    if (!nodeId || !attachmentId || byAttachment.has(attachmentId)) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const att = node.data.attachments?.find((a) => a.id === attachmentId)
      ?? shownGuidance(node.data).flatMap(record => record.attachments).find(a => a.id === attachmentId);
    if (!att) return;
    byAttachment.set(attachmentId, {
      id: attachmentId,
      kind: att.type.startsWith('image/') ? 'image' : 'document',
      name: att.name,
      mime_type: att.type,
      size: att.size,
      fingerprint: attachmentFingerprint(att),
      model_projection: { mode: projectionMode(att) },
      source: { node_id: node.id },
    });
  };
  built.sources.forEach((s) => (s.attachmentIds ?? [s.attachmentId]).forEach((id) => collect(s.nodeId, id)));
  built.imageSources.forEach((s) => collect(s.nodeId, s.attachmentId));

  const references = built.sources
    .filter((s) => s.layer === 'reference' && s.refSourceId)
    .map((s) => ({ source_node_id: s.refSourceId! }));

  const body = {
    format: 'thoughtdag.context-bundle' as const,
    version: 0 as const,
    graph: {
      project_id: opts.projectId ?? null,
      snapshot_hash: await graphSnapshotHash(nodes, edges),
      target_node_id: targetNodeId,
    },
    intent: {
      task: opts.task ?? target?.data.question ?? '',
      language: opts.language ?? null,
    },
    context: { messages, materials: [...byAttachment.values()], references },
    execution_hints: {
      preferred_model: opts.preferredModel ?? target?.data.model ?? null,
      required_tools: [] as string[],
      required_mcp_servers: [] as string[],
    },
    budget: {
      estimated_tokens: built.messages.reduce((s, m) => s + countTokens(m.content), 0),
      limit: null,
      truncation: 'none' as const,
    },
  };

  const contentHash = await sha256Hex(canonicalStringify(body));
  return {
    ...body,
    id: `cb_${contentHash.slice(0, 16)}`,
    created_at: opts.now,
    provenance: { source_runs: [], compiler: { name: 'thoughtdag', adapter_id: null } },
    integrity: { content_hash: `sha256:${contentHash}` },
  };
}
