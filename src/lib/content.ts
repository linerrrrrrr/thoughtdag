import { isRunnableKind, type Attachment, type RunnableKind, type ThoughtData, type ThoughtNode } from '../types';
import { generateId, countTokens } from '../utils';
import { useStore } from '../store';
import { triggerParadigmCascade } from '../store/streaming';
import { placeNewNodes } from './layout';
import type { InsertionTarget } from './canvas-insertion';
import { COLORS } from './constants';
import { newNodeWidth } from './node-geometry';
import { pruneHighlights } from './highlight-match';
import { openPdf, processFile, readFileToAttachment, renderPdfRecognitionPage } from './attachments';
import { internAttachment, loadNodePdfFile } from './attachment-vault';
import { finishPdfImport, reportPdfImport } from './pdf-import-progress';
import { fetchUrlSnapshot, llmCall } from './api';
import { backgroundCall, apiVisionModels, BACKGROUND_TIMEOUT_MS } from './background-model';
import { getModelsOnce } from './use-models';
import { contextSignal } from './context-policy';
import { toast, useUiStore } from './ui-store';
import { t, fmt, useI18n } from '../i18n';
import { documentCopyText, isEditableDocument } from './document-copy';
import { blankOfficeBlob, officeMime, type OfficeFormat } from './office-formats';
import { adjacentFilePosition } from './single-file-nodes';
import { condenseGuard } from './condense-guard';
import { isViewerMode } from './viewer';
import { useProjects } from '../store/projects';
import { readDefaultPythonPath } from './runnable-preferences';
import { isLocalChat, planAccountLabel, planModelId } from '../../runtime/api-model-sources.mjs';

// Content nodes: canvas material (Markdown / file / link). Shared creation and
// ingestion used by the palette, canvas paste, and canvas drop.

export function isContentKind(kind?: ThoughtData['stepKind']): boolean {
  return kind === 'markdown' || kind === 'file' || kind === 'link';
}

const runnableExamples: Record<RunnableKind, string> = {
  python: 'print(sum(range(1, 6)))',
  'notebook-cell': 'values = [1, 2, 3]\nsum(values)',
  cli: 'tree',
};

export function buildContentNode(
  kind: 'markdown' | 'file' | 'link' | RunnableKind,
  position: { x: number; y: number },
  init?: { question?: string; linkUrl?: string; displayName?: string },
  existingNodes: readonly ThoughtNode[] = [],
): ThoughtNode & { width: number } {
  const id = generateId();
  const question = init?.question ?? (isRunnableKind(kind) ? runnableExamples[kind] : '');
  const pythonPath = kind === 'python' || kind === 'notebook-cell' ? readDefaultPythonPath() : '';
  return {
    id,
    type: 'thought',
    position,
    width: newNodeWidth(existingNodes, kind),
    // big pastes start capped (body scrolls); short documents grow naturally
    ...(isRunnableKind(kind) || init?.question && init.question.length > 1200 ? { height: 480 } : {}),
    dragHandle: '.drag-handle',
    data: {
      question,
      stepKind: kind,
      ...(pythonPath && { runnableEnvironment: { type: 'local' as const, pythonPath } }),
      ...(init?.displayName && { displayName: init.displayName }),
      linkUrl: init?.linkUrl,
      createdAt: new Date().toISOString(),
      response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: countTokens(question),
      highlights: [], highlightMode: 'tag',
      attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
    },
  };
}

export function spawnContentNode(
  kind: 'markdown' | 'file' | 'link' | RunnableKind,
  position: InsertionTarget,
  init?: { question?: string; linkUrl?: string; displayName?: string; findRoom?: boolean; attachment?: Attachment; anchor?: ThoughtData['anchor'] },
  getState = useStore.getState,
): string {
  const st = getState();
  const node = buildContentNode(kind, typeof position === 'function' ? { x: 0, y: 0 } : position, init, st.nodes);
  if (kind === 'file' && init?.attachment) node.data.attachments = [init.attachment];
  if (init?.anchor) node.data.anchor = init.anchor;
  if (typeof position === 'function') node.position = position(node, st.nodes);
  st.pushHistory();
  const nodes = [...getState().nodes, node];
  st.setNodes(init?.findRoom ? placeNewNodes(nodes, st.edges, [node.id], node.position) : nodes);
  if (kind === 'file' && init?.attachment) st.logEvent('material-add', node.id, { type: init.attachment.type });
  st.pushHistory();
  if (node.data.question && !isRunnableKind(kind)) triggerParadigmCascade(getState, node.id);
  return node.id;
}

export function createBlankDocx(position: { x: number; y: number }) {
  return createBlankOffice(position, 'docx');
}

/** Assemble and import the package before publishing its node so a failed
 * conversion or a single Undo never leaves an empty file slot behind. */
export async function createBlankOffice(position: InsertionTarget, format: OfficeFormat, { findRoom = typeof position !== 'function' } = {}) {
  const project = useProjects.getState().activeId;
  const current = () => !useProjects.getState().switching && useProjects.getState().activeId === project;
  if (isViewerMode || !current() || condenseGuard()) return;
  try {
    const blob = await blankOfficeBlob(format);
    if (!current()) return;
    const name = t(format === 'xlsx' ? 'document.untitledSheet' : format === 'pptx' ? 'document.untitledSlides' : 'document.untitled');
    const source = await readFileToAttachment(new File([blob], name + '.' + format, { type: officeMime(format) }));
    if (!source) throw new Error('Invalid blank Office package');
    const attachment = await internAttachment(source);
    if (!current() || condenseGuard()) return;
    const existing = new Set(useStore.getState().nodes.flatMap(node => node.data.attachments?.map(item => item.name) ?? []));
    for (let i = 2; existing.has(attachment.name); i++) attachment.name = `${name} ${i}.${format}`;
    return spawnContentNode('file', position, { attachment, findRoom });
  } catch {
    if (current()) toast('error', t('document.createFailed'));
  }
}

/** Save the editable fields together. A runnable's recorded output stays
 * associated with the exact source that produced it until the next run. */
export function saveContentNodeSource(id: string, kind: 'markdown' | RunnableKind, source: string, displayName?: string,
  canvas?: ReturnType<typeof useStore.getState>): boolean {
  const store = canvas ?? useStore.getState();
  const node = store.nodes.find(item => item.id === id);
  if (isViewerMode || (!canvas && useProjects.getState().switching) || node?.data.stepKind !== kind || condenseGuard()) return false;
  const name = displayName === undefined ? node.data.displayName : displayName.replace(/\s+/g, ' ').trim() || undefined;
  if (node.data.question === source && node.data.displayName === name) return true;
  store.pushHistory();
  store.setNodes(store.nodes.map(item => item.id === id ? { ...item, data: {
    ...item.data, question: source, displayName: name,
    // Markdown material is stored in question. Older readers used both
    // unscoped and question marks for this same body.
    highlights: kind === 'markdown' && item.data.question !== source
      ? pruneHighlights(item.data.highlights, source, source) : item.data.highlights,
    tokenCount: item.data.question === source ? item.data.tokenCount
      : countTokens(isRunnableKind(kind) ? source + '\n' + item.data.response : source),
  } } : item));
  store.pushHistory();
  return true;
}

/**
 * Word / Excel selections arrive as TAB-separated text — turn them into a
 * real markdown table (the Markdown renderer does the rest). Anything else
 * passes through untouched.
 */
export function clipboardTextToMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (lines.length >= 2 && lines.every((l) => l.includes('\t'))) {
    const rows = lines.map((l) => l.split('\t').map((c) => c.trim().replace(/\|/g, '\\|')));
    const cols = Math.max(...rows.map((r) => r.length));
    const pad = (r: string[]) => [...r, ...Array(cols - r.length).fill('')];
    const [head, ...body] = rows.map(pad);
    return [
      `| ${head.join(' | ')} |`,
      `| ${head.map(() => '---').join(' | ')} |`,
      ...body.map((r) => `| ${r.join(' | ')} |`),
    ].join('\n');
  }
  return text;
}

/** Add files to a content node; a filled material slot advances a waiting run. */
/** One judge call turns a material's extracted text into the micro
    topic + one-line takeaway the map surfaces show — so a dropped PDF reads
    as "review methodology guide", not "smith2024.pdf". Fire-and-forget;
    short materials skip the call (their name is label enough). */
export function generateMaterialSummary(nodeId: string, name: string, text: string): void {
  if (text.length < 400 || useUiStore.getState().explicitContextOnly) return;
  const signal = contextSignal('automatic');
  const projectId = useProjects.getState().activeId;
  const node = useStore.getState().nodes.find((n) => n.id === nodeId);
  if (!node || !isContentKind(node.data.stepKind)) return;
  // Labels follow the INTERFACE language (the digest precedent): an English
  // paper on a Chinese map gets a Chinese plaque — the map speaks to its
  // reader, the material keeps its own language inside.
  const labelLang = useI18n.getState().lang === 'zh' ? 'Chinese' : 'English';
  backgroundCall([
    { role: 'user', content: `A source material on a thinking map:\n\n[${name}]\n${text.slice(0, 6000)}\n\nCompress it for a map plaque. Output exactly ONE line in the format: topic | takeaway\n\ntopic: the subject as a bare noun phrase. Hard limit: 6 characters for CJK languages, 14 characters otherwise.\n\ntakeaway: what this material contains or claims, one plain clause. Hard limit: 18 characters for CJK languages, 40 characters otherwise.\n\nBoth in ${labelLang} (the reader's interface language), regardless of the material's language. Never use dash characters (—, –, -); use commas or colons instead. Output only that one line.` },
  ], { signal }).then(({ text: raw }) => {
    if (signal.aborted || useProjects.getState().switching || useProjects.getState().activeId !== projectId) return;
    const line = raw.trim().split('\n')[0].trim();
    const m = line.match(/^([^|｜]+?)\s*[|｜]\s*(.+)$/s);
    const topic = m ? m[1].trim() : undefined;
    const claim = m ? m[2].trim() : line;
    if (claim) useStore.getState().setMaterialSummary(nodeId, claim, topic);
  }).catch(() => {});
}

export async function ingestFiles(nodeId: string, files: FileList | File[]): Promise<void> {
  // An asynchronous file read must never land in a different project.
  const projectKey = useStore.persist.getOptions().name;
  const { useProjects } = await import('../store/projects');
  if (useStore.persist.getOptions().name !== projectKey || useProjects.getState().switching) return;
  let notified = false;
  for (const file of Array.from(files)) {
    let destinationId: string | undefined;
    const progressToken = crypto.randomUUID();
    try { await processFile(file, {
      add: (att) => {
        if (useStore.persist.getOptions().name !== projectKey) return false;
        const state = useStore.getState();
        const target = state.nodes.find(node => node.id === nodeId);
        if (!target || target.data.stepKind !== 'file') return false;
        if ((target.data.attachments?.length ?? 0) === 0) {
          destinationId = nodeId;
          state.addAttachment(destinationId, att);
        } else {
          // Create the new node and its file in one history step, so Undo
          // removes the imported document instead of leaving an empty card.
          // A file added to a connected material inherits its outgoing
          // connections, just as it did inside the original multi-file node.
          const next = buildContentNode('file', target.position, undefined, state.nodes);
          next.position = adjacentFilePosition(state.nodes, target, next.width);
          destinationId = next.id;
          const outgoing = state.edges.filter(edge => edge.source === nodeId).map(edge => ({
            ...edge, id: `edge-${next.id}-${generateId()}`, source: next.id, selected: false,
          }));
          state.pushHistory();
          useStore.setState(current => ({
            nodes: [...current.nodes, { ...next, data: { ...next.data, attachments: [att] } }],
            edges: [...current.edges, ...outgoing],
          }));
          state.logEvent('material-add', next.id, { type: att.type });
          for (const edge of outgoing) state.logEvent('connect', edge.id);
          state.pushHistory();
        }
        if (!useStore.getState().nodes.find(node => node.id === destinationId)?.data.attachments?.some(item => item.id === att.id)) {
          destinationId = undefined;
          return false;
        }
        if (destinationId !== nodeId && !notified) {
          toast('info', t('content.filesInSeparateNodes'));
          notified = true;
        }
        triggerParadigmCascade(useStore.getState, destinationId);
        // Images auto-extract on arrival: one VLM call, cached forever as
        // the image's companion text (same slot PDFs use)
        if (att.type.startsWith('image/')) void extractImage(destinationId, att.id, { automatic: true });
      },
      update: (attId, patch) => {
        if (!destinationId || useStore.persist.getOptions().name !== projectKey) return;
        const target = useStore.getState().nodes.find(node => node.id === destinationId);
        if (!target?.data.attachments?.some(att => att.id === attId)) return;
        useStore.getState().setAttachmentData(destinationId, attId, patch);
        // PDF text arrives late — re-check readiness after extraction
        triggerParadigmCascade(useStore.getState, destinationId);
        if (patch.extractedText) {
          const att = useStore.getState().nodes.find((n) => n.id === destinationId)?.data.attachments?.find((a) => a.id === attId);
          generateMaterialSummary(destinationId, att?.name ?? '', patch.extractedText);
        }
      },
      progress: progress => reportPdfImport(nodeId, progressToken, file.name, progress),
    }); } finally { finishPdfImport(nodeId, progressToken); }
  }
}

// "Strongest available vision model" heuristic: flagship tiers understand
// scientific figures (axes, panels, trends) far better than the free tiers,
// and extraction runs ONCE per image — spend where it counts.
function visionRank(m: { id: string; name: string }): number {
  const s = `${m.id} ${m.name}`.toLowerCase();
  if (/max|opus|4o|gpt-5|sonnet/.test(s)) return 4;
  if (/plus|pro/.test(s)) return 3;
  if (/flash|lite|mini|nano/.test(s)) return 1;
  return 2;
}

// Vision candidate order: the user's explicit pick (capabilities panel)
// first, then strongest-first, session-failed keys pushed to the back.
function rankVision(vision: { id: string; name: string }[]): { id: string; name: string }[] {
  const pref = useUiStore.getState().visionModelPref;
  const chosen = pref && pref !== 'auto' ? pref : useUiStore.getState().selectedModel;
  const plan = isLocalChat(chosen) ? chosen : planModelId(chosen, 'api');
  if (plan) return vision.filter(model => model.id === plan);
  const ranked = vision.filter(model => !isLocalChat(model.id) && !planAccountLabel(model.id)).sort((a, b) => visionRank(b) - visionRank(a));
  const usable = ranked.filter((m) => !extractionAuthFailed.has(m.id));
  const base = usable.length > 0 ? usable : ranked; // stale cache shouldn't dead-end us
  if (pref && pref !== 'auto') {
    const picked = vision.find((m) => m.id === pref);
    if (picked) return [picked, ...base.filter((m) => m.id !== pref)];
  }
  return base;
}

// Models whose keys were rejected THIS session — a stale key in .env keeps
// its models registered (registration is key-presence, not validation), so
// remember failures instead of stumbling over them for every image.
const extractionAuthFailed = new Set<string>();

// Retina screenshots are huge and PNGs can carry alpha — some VLMs silently
// crush oversized images or composite transparency into a "blank" frame.
// Normalize before sending: cap the long edge, flatten onto white, JPEG.
async function normalizeImageForVision(base64: string, mimeType: string): Promise<{ data: string; mimeType: string }> {
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('decode failed'));
      img.src = `data:${mimeType};base64,${base64}`;
    });
    const MAX = 1568;
    const scale = Math.min(1, MAX / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { data: base64, mimeType };
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const out = canvas.toDataURL('image/jpeg', 0.92);
    return { data: out.split(',')[1], mimeType: 'image/jpeg' };
  } catch {
    return { data: base64, mimeType }; // undecodable → send the original
  }
}

/**
 * Auto-extract an image into companion text. The prompt self-routes: the
 * model first classifies the image (photo / screenshot / diagram /
 * scientific figure / document) and then extracts at the finest depth for
 * that type — no user interaction. Dual channel by default: the text is an
 * INDEX of the image, not a replacement; the image itself still flows to
 * vision models downstream.
 *
 * Multi-LLM aware: tries vision models strongest-first and FALLS BACK down
 * the ranking on failure; every error is reported with the model that
 * produced it (no vendor assumptions), and the winning model is recorded
 * on the attachment (extraction provenance).
 */
export async function extractImage(nodeId: string, attId: string, { automatic = false } = {}): Promise<void> {
  if (automatic && useUiStore.getState().explicitContextOnly) return;
  const signal = automatic ? contextSignal('automatic') : undefined;
  const projectId = useProjects.getState().activeId;
  const ownsCanvas = () => !useProjects.getState().switching && useProjects.getState().activeId === projectId;
  const st = useStore.getState();
  const att = st.nodes.find((n) => n.id === nodeId)?.data.attachments?.find((a) => a.id === attId);
  if (!att || !att.type.startsWith('image/')) return;

  const data = await getModelsOnce();
  const vision = apiVisionModels(data?.models ?? []);
  if (!ownsCanvas() || signal?.aborted || vision.length === 0) return;
  const candidates = rankVision(vision);
  if (!candidates.length) return;

  st.setAttachmentData(nodeId, attId, { isExtracting: true });
  const image = await normalizeImageForVision(att.content, att.type);
  const failures: string[] = [];
  for (const model of candidates) {
    if (!ownsCanvas()) return;
    try {
      signal?.throwIfAborted();
      // a model that never answers passes to the next instead of leaving the image reading forever
      const text = await llmCall(
        [{ role: 'user', content: t('content.extractPrompt') }],
        [image],
        model.id,
        { timeoutMs: BACKGROUND_TIMEOUT_MS, signal },
      );
      signal?.throwIfAborted();
      if (!ownsCanvas()) return;
      const current = useStore.getState().nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === attId);
      if (!current?.isExtracting) return;
      if (current.extractedText !== att.extractedText) {
        st.setAttachmentData(nodeId, attId, { isExtracting: false });
        return;
      }
      st.setAttachmentData(nodeId, attId, { isExtracting: false, extractedText: text.trim(), extractedBy: model.id });
      generateMaterialSummary(nodeId, att.name, text.trim());
      if (failures.length > 0) {
        toast('info', `${t('content.extractFellBack')} ${model.name} — ${failures.join('; ')}`);
      }
      return;
    } catch (err) {
      if (!ownsCanvas()) return;
      if (signal?.aborted) {
        st.setAttachmentData(nodeId, attId, { isExtracting: false });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`${model.name}: ${msg}`);
      // Key problems are permanent for the session — skip this model next time
      if (/api.?key|unauthorized|forbidden|401|403|invalid/i.test(msg)) extractionAuthFailed.add(model.id);
    }
  }
  useStore.getState().setAttachmentData(nodeId, attId, { isExtracting: false });
  toast('error', `${t('content.extractFailed')} — ${failures.join('; ')}`);
}

/** Marker the reader uses to keep page provenance inside the extracted copy. */
export const PDF_PAGE_MARK = (n: number) => `<!-- tdag-page:${n} -->`;

export function recognitionPageCount(att?: Attachment) {
  if (att?.type !== 'application/pdf') return 0;
  if (att.pageImages?.length) return att.pageImages.length;
  return att.content || att.contentInVault || att.pdfFileRevision || att.pdfFileContent ? att.numPages ?? 0 : 0;
}

async function* recognitionImages(att: Attachment, isCancelled: () => boolean) {
  // Older canvases may have only their saved PNGs.
  if (att.pageImages?.length) {
    for (const [index, png] of att.pageImages.entries()) {
      if (isCancelled()) return;
      yield { page: index + 1, total: att.pageImages.length, image: await normalizeImageForVision(png, 'image/png') };
    }
    return;
  }
  const doc = await openPdf(await loadNodePdfFile(att));
  try {
    for (let page = 1; page <= doc.numPages; page++) {
      if (isCancelled()) return;
      const data = await renderPdfRecognitionPage(doc, page).catch(() => undefined);
      yield { page, total: doc.numPages, image: data ? { data, mimeType: 'image/jpeg' } : undefined };
    }
  } finally {
    await doc.destroy();
  }
}

/**
 * Per-page vision recognition for a PDF attachment: the image-extraction
 * channel applied page by page. Each rendered page image goes through the
 * same ranked vision models as extractImage; the results are stitched into
 * ONE Markdown copy (formulas as KaTeX) with page markers, written to
 * extractedText — the visible, editable text both the reader and downstream
 * context read. This is NOT a built-in OCR engine: external output (MinerU
 * etc.) can replace the same field by editing.
 */
export async function recognizePdfPages(
  nodeId: string,
  attId: string,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean,
): Promise<void> {
  const att = useStore.getState().nodes.find((n) => n.id === nodeId)?.data.attachments?.find((a) => a.id === attId);
  if (!att || !recognitionPageCount(att)) return;
  const project = useStore.persist.getOptions().name;
  const stopped = () => isCancelled() || project !== useStore.persist.getOptions().name;

  const data = await getModelsOnce();
  const vision = apiVisionModels(data?.models ?? []);
  if (vision.length === 0) return; // no vision model: the capabilities panel explains
  const candidates = rankVision(vision);
  if (!candidates.length) return;

  const parts: string[] = [];
  let winner: string | undefined; // sticky: once a model works, keep it for the rest
  for await (const { page, total, image } of recognitionImages(att, stopped)) {
    if (stopped()) return;
    const order = winner ? [...candidates].sort((a, b) => (b.id === winner ? 1 : 0) - (a.id === winner ? 1 : 0)) : candidates;
    let pageMd: string | null = null;
    for (const model of order) {
      if (!image) break;
      if (stopped()) return;
      try {
        pageMd = (await llmCall([{ role: 'user', content: t('content.pdfPagePrompt') }], [image], model.id, { timeoutMs: BACKGROUND_TIMEOUT_MS })).trim();
        winner = model.id;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/api.?key|unauthorized|forbidden|401|403|invalid/i.test(msg)) extractionAuthFailed.add(model.id);
      }
    }
    parts.push(`${PDF_PAGE_MARK(page)}\n\n${pageMd ?? `*${fmt(t('reader.pageFail'), { n: page })}*`}`);
    onProgress(page, total);
  }
  if (stopped()) return;
  if (!winner) {
    toast('error', t('content.extractFailed'));
    return;
  }
  useStore.getState().pushHistory();
  useStore.getState().setAttachmentData(nodeId, attId, { extractedText: parts.join('\n\n'), extractedBy: winner });
  useStore.getState().pushHistory();
  toast('success', t('reader.recognizeDone'));
}

/**
 * The reader's guided digest: one short, intuitive post (NOT a summary) in
 * the UI language, with (p.N) anchors that jump back into the original.
 * The digest is a NODE grown from the material — the One Rule applies: wire
 * it downstream and later questions ride the material's best compression
 * instead of its full text. The reader's digest tab is a view of this node;
 * versions/rerun/model provenance all come from node machinery (rerunNode
 * routes digestOf nodes through the digest prompt). Runs on the user's
 * selected model — a reading deliverable, not a background chore.
 */
export async function generateDigest(nodeId: string, attId: string): Promise<boolean> {
  const st = useStore.getState();
  const att = st.nodes.find((n) => n.id === nodeId)?.data.attachments?.find((a) => a.id === attId);
  if (!att || !(isEditableDocument(att) ? documentCopyText(att) : att.extractedText)?.trim()) return false;

  let digestNode = st.nodes.find((n) => n.data.digestOf === attId);
  if (!digestNode) {
    const id = generateId();
    const question = fmt(t('content.digestNodeQuestion'), { name: att.name });
    const node: ThoughtNode = {
      id,
      type: 'thought',
      width: newNodeWidth(st.nodes),
      position: { x: 0, y: 0 },
      dragHandle: '.drag-handle',
      data: {
        question,
        digestOf: attId,
        response: '', responses: [], responseIndex: -1,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: countTokens(question),
        highlights: [], highlightMode: 'tag',
        attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      },
    };
    const edge = {
      id: `edge-${nodeId}-${id}`,
      source: nodeId,
      target: id,
      sourceHandle: 'continue',
      targetHandle: 'top',
      type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeWidth: 2 },
      animated: false,
      markerEnd: { type: 'arrowclosed' as const, color: COLORS.accent, width: 18, height: 18 },
      data: {},
    };
    const edges = [...st.edges, edge];
    st.pushHistory();
    useStore.setState({ nodes: placeNewNodes([...st.nodes, node], edges, [id]), edges });
    st.pushHistory();
    digestNode = useStore.getState().nodes.find((n) => n.id === id);
    if (!digestNode) return false;
  }

  await useStore.getState().rerunNode(digestNode.id);
  const after = useStore.getState().nodes.find((n) => n.id === digestNode.id);
  if (!after || after.data.generationFailed || !after.data.response.trim()) {
    toast('error', t('content.digestFailed'));
    return false;
  }
  return true;
}

/** Fetch the URL server-side and store the stamped text snapshot on the node. */
/** A link card still waiting for its page: no text yet and no error title. */
const linkPending = (d: ThoughtData) => !d.question && !d.linkTitle;

export async function fetchLinkIntoNode(nodeId: string, url: string): Promise<void> {
  const patch = (p: Partial<ThoughtData>) => useStore.setState((s) => ({
    nodes: s.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...p } } : n)),
  }));
  patch({ linkTitle: undefined }); // retry path: back to the loading state
  try {
    const snap = await fetchUrlSnapshot(url);
    // With the full page in hand, the extraction pipeline replaces the
    // crude tag strip: main content as Markdown into `question` (the model
    // channel), the page itself kept for the reader's original view. An
    // older proxy without `html` keeps the legacy text path untouched.
    let text = snap.text;
    let title = snap.title || undefined;
    if (snap.html) {
      try {
        const { extractHtmlMaterial } = await import('./html-material');
        const r = await extractHtmlMaterial(snap.html, { baseUrl: url });
        if (r.markdown.trim()) text = r.markdown;
        if (!title && r.title) title = r.title;
      } catch { /* the regex text stands */ }
    }
    patch({
      question: text,
      linkSnapshotHtml: snap.html || undefined,
      linkTitle: title,
      linkFetchedAt: snap.fetchedAt,
      tokenCount: countTokens(text),
    });
    useStore.getState().settleNode(nodeId, linkPending);
    triggerParadigmCascade(useStore.getState, nodeId);
  } catch (err) {
    patch({ linkTitle: `⚠ ${err instanceof Error ? err.message : 'fetch failed'}` });
    useStore.getState().settleNode(nodeId, linkPending);
  }
}
