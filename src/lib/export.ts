import { appSettings } from './disk-storage';
import { portableAnswerMarkdown } from './answer-assets';
import { set as idbSet, del as idbDel } from './disk-storage';
import { useStore, stripTransient } from '../store';
import { getModelsOnce, reconcileModelId } from './use-models';
import { useProjects, projectStorageKey, adoptImportedProject, switchProject } from '../store/projects';
import { detectFormat, listConversations, type ImportableConversation } from './import-chat';
import { partitionContext } from './graph';
import { referenceExcerpt } from './overview-ruler';
import { savedDocxRulerEdges } from './docx-ruler-data';
import { normalizeConversationEdge } from './normalize-graph';
import { mindMapReferenceBlocks, normalizeMindMapLinks } from './mind-map-context';
import { countTokens } from '../utils';
import { confirmDialog, toast, useUiStore } from './ui-store';
import { decodeBytes, encodeBytes, inlineVaultedAttachment, inlineVaultedContent, internAttachment, internNodes } from './attachment-vault';
import { importPromptQueues, mapPromptResources, savePromptQueues, type PromptQueueEntries, type PromptQueueResources } from './prompt-queue/canvas-data';
import { hasCanvasFileHost, portableCanvasFiles, validCanvasPath } from './canvas-file-layout';
import { canvasFiles } from './managed-document-file';
import { captureImportedCodexVisuals } from './codex-visual-host';
import { ensureAgentHost } from './agents/host';
import { t, fmt } from '../i18n';
import type { ThoughtNode } from '../types';
import { isRunnableKind } from '../types';
import { runnableRecord } from './runnable-record';
import { fence } from './notebook';
import type { ProjectMeta, ProjectPlacement } from '../store/projects';
import type { PersistedState } from '../store/types';
import { activeProject, activeProjectName, EXPORT_FORMAT_VERSION } from './canvas-export-metadata';
import { readingArchive, type ReadingArchive } from './reading/archive';
import { portableJson, readPortableJson } from './portable-json';

export { activeProjectName, EXPORT_FORMAT_VERSION };
// Must match the main store's persist `version` — a mismatched envelope
// silently hydrates to an empty canvas.
const PERSIST_VERSION = 1;

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'canvas';
}

export function downloadFile(filename: string, content: string | Blob, mime: string): void {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string, { notify = true } = {}): Promise<void> {
  await navigator.clipboard.writeText(text);
  if (notify) toast('success', t('toast.copied'));
}

export async function exportActiveProjectHtml(): Promise<void> {
  const { nodes, edges } = useStore.getState();
  const project = activeProject();
  const projectId = useProjects.getState().activeId;
  // Mounted controls and panels belong to the active canvas. A file must
  // never combine one project's graph with another project's window.
  let switched = false;
  const unsubscribe = useProjects.subscribe(state => { if (state.activeId !== projectId) switched = true; });
  const checkProject = () => { if (switched) throw new Error('The active canvas changed during HTML export'); };
  const name = project?.name ?? 'canvas';
  let progress: string | undefined;
  try {
    const { confirmIfSensitive } = await import('./sensitive-scan');
    if (!await confirmIfSensitive(nodes)) return;
    progress = toast('info', t('richDocument.exporting'), 0);
    const { buildCanvasHtml } = await import('./canvas-html');
    checkProject();
    const html = await buildCanvasHtml(name, nodes, savedDocxRulerEdges(nodes, edges));
    checkProject();
    downloadFile(`${sanitizeFilename(name)}.html`, html, 'text/html;charset=utf-8');
    toast('success', fmt(t('toast.exported'), { name }));
  } catch (error) {
    console.error('[thoughtdag] HTML export failed', error);
    toast('error', t('richDocument.exportFailed'));
  } finally {
    unsubscribe();
    if (progress) useUiStore.getState().dismissToast(progress);
  }
}

// ─── Whole-canvas JSON backup ───────────────────────────────────
export async function buildCanvasBackup(project: Pick<ProjectMeta, 'name' | 'fileFolders'> & { id: string | null },
  graph: PersistedState & { queueEntries?: PromptQueueEntries; queueResources?: PromptQueueResources },
  opts?: { sharedReadonly?: boolean }) {
  const { nodes: rawNodes, edges, events, lastNodeNumber } = graph;
  const { nodes, fileFolders } = await portableCanvasFiles(project.id, await inlineVaultedContent(rawNodes), project.fileFolders);
  const promptQueues = await mapPromptResources(graph.promptQueues ?? savePromptQueues(graph.queueEntries ?? {}, graph.queueResources ?? {}), inlineVaultedAttachment);
  return {
    version: EXPORT_FORMAT_VERSION,
    name: project.name,
    projectId: project.id,
    fileFolders,
    exportedAt: new Date().toISOString(),
    // a courtesy flag, not a lock: the importing side asks before turning
    // this into an editable copy (a file in someone's hands is theirs)
    ...(opts?.sharedReadonly ? { sharedReadonly: true } : {}),
    ...(!opts?.sharedReadonly && readingArchive(graph)),
    nodes: stripTransient(nodes),
    lastNodeNumber,
    edges: normalizeMindMapLinks(nodes, savedDocxRulerEdges(rawNodes, edges).map(normalizeConversationEdge)),
    events,
    ...(promptQueues && { promptQueues }),
  };
}

export async function exportActiveProjectJson(opts?: { sharedReadonly?: boolean }): Promise<void> {
  // The read-only viewer has a graph but no local catalog entry.
  const project = activeProject() ?? { id: null, name: 'canvas' };
  const payload = await buildCanvasBackup(project, useStore.getState(), opts);
  const { confirmIfSensitive } = await import('./sensitive-scan');
  if (!await confirmIfSensitive(payload.nodes, payload)) return;
  appSettings.setItem('thoughtdag.lastBackupAt', String(Date.now()));
  downloadFile(`${sanitizeFilename(project.name)}.thoughtdag.json`, portableJson(payload), 'application/json');
  toast('success', fmt(t('toast.exported'), { name: project.name }));
}

/** An explicit, portable editing copy. The host allocates each name exclusively
 * so creating another copy never overwrites someone's external edits. */
export async function writeCanvasWorkspaceCopy(canvasId: string): Promise<string | null> {
  const project = activeProject();
  const isCurrent = () => useProjects.getState().activeId === canvasId && !useProjects.getState().switching;
  if (project?.id !== canvasId || !isCurrent()) return null;
  const payload = await buildCanvasBackup(project, useStore.getState());
  const { confirmIfSensitive } = await import('./sensitive-scan');
  if (!isCurrent() || !await confirmIfSensitive(payload.nodes, payload) || !isCurrent()) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(payload, null, 2));
  const { path } = await canvasFiles(canvasId, {
    op: 'treeUpload', path: 'canvas.thoughtdag.json',
    uniqueName: true, base64: encodeBytes(bytes),
  });
  const { fileTreeChanged } = await import('./canvas-files');
  fileTreeChanged();
  toast('success', fmt(t('canvasFiles.copySaved'), { name: path }));
  return path;
}

export async function importCanvasWorkspaceCopy(canvasId: string, path: string): Promise<void> {
  const isCurrent = () => useProjects.getState().activeId === canvasId && !useProjects.getState().switching;
  if (!isCurrent()) return;
  const { base64 } = await canvasFiles(canvasId, { op: 'treeRead', path });
  if (!isCurrent()) return;
  const file = new File([decodeBytes(base64)], path.split('/').pop()!, { type: 'application/json' });
  const result = await importNativeCanvas(file);
  if (typeof result === 'object') throw new Error(result.error);
}

/**
 * Parse any supported file. Returns 'own' after importing a ThoughtDAG
 * backup directly, or the conversation list of a ChatGPT/Claude export so
 * the caller can show a picker.
 */
export async function parseImportFile(file: File): Promise<
  { kind: 'own'; ok: boolean } | { kind: 'chat'; conversations: ImportableConversation[] } | { kind: 'error' }
> {
  let text: string | undefined;
  let parsed: unknown;
  try {
    if (file.size > 128 * 1024 * 1024) parsed = await readPortableJson(file);
    else parsed = JSON.parse(text = await file.text());
  } catch {
    // Not one JSON document — maybe a runner session (JSONL, one event per
    // line). Runner sessions import read-only through the same modal.
    const { anyRunnerSessionConversation } = await import('./adapters');
    const session = file.size < 512 * 1024 * 1024 && await anyRunnerSessionConversation(text ?? await file.text());
    if (session) return { kind: 'chat', conversations: [session] };
    toast('error', t('toast.importFailedJson'));
    return { kind: 'error' };
  }
  // The manifest also carries nodes/edges arrays, but they are audit
  // records, not canvas nodes — importing them would build a broken canvas.
  if ((parsed as { format?: string } | null)?.format === 'thoughtdag-manifest') {
    toast('error', t('toast.importManifest'), 9000);
    return { kind: 'error' };
  }
  const format = detectFormat(parsed);
  if (format === 'chatgpt' || format === 'claude') {
    const conversations = listConversations(parsed);
    if (conversations.length === 0) {
      toast('error', t('toast.importNoConversations'));
      return { kind: 'error' };
    }
    return { kind: 'chat', conversations };
  }
  return { kind: 'own', ok: await importProjectFromFile(file, parsed) };
}

// A canvas node must at least place and describe itself; anything else
// (manifests, foreign JSON with nodes/edges arrays) is rejected up front
// instead of crashing later inside stripTransient/React Flow.
function looksLikeCanvasNodes(nodes: unknown[]): boolean {
  return nodes.every((n) => {
    const node = n as Partial<ThoughtNode>;
    return !!node && typeof node.id === 'string'
      && !!node.position && Number.isFinite(node.position.x) && Number.isFinite(node.position.y)
      && !!node.data && typeof node.data === 'object' && !Array.isArray(node.data);
  });
}

/** Convert selected chat conversations, one new project each. */
export async function importChatConversations(convs: ImportableConversation[]): Promise<void> {
  let firstId: string | null = null;
  let total = 0;
  for (const conv of convs) {
    const graph = conv.build();
    const { edges } = graph;
    const nodes = conv.source === 'codex' ? await captureImportedCodexVisuals(graph.nodes, ensureAgentHost) : graph.nodes;
    if (nodes.length === 0) continue;
    // Arrive at the working tail, not a bird's-eye column of 200 turns —
    // the canvas consumes this once on its next mount.
    if (firstId === null) {
      const { useUiStore } = await import('./ui-store');
      useUiStore.getState().setArrivalFocusNodeId(nodes[nodes.length - 1].id);
    }
    const id = crypto.randomUUID();
    await idbSet(projectStorageKey(id), JSON.stringify({
      state: { nodes: stripTransient(nodes), edges: normalizeMindMapLinks(nodes, edges.map(normalizeConversationEdge)) },
      version: PERSIST_VERSION,
    }));
    await adoptImportedProject(id, conv.title.slice(0, 60));
    firstId ??= id;
    total += nodes.length;
  }
  if (firstId) {
    toast('success', fmt(t('toast.importedChats'), { n: convs.length, m: total }));
  }
}

/** Imported canvases carry the AUTHOR's model pins (e.g. gateway slugs);
    the importer may reach the same families through different providers.
    Same family here → remap to the local id; unreachable → keep the pin
    (the author's intent survives a round-trip) and warn — generation
    falls back honestly at run time. */
async function reconcileImportedModels(nodes: ThoughtNode[], notify = true): Promise<ThoughtNode[]> {
  const data = await getModelsOnce();
  if (!data || data.models.length === 0) return nodes;
  const remapped = new Set<string>();
  const missing = new Set<string>();
  const out = nodes.map((n) => {
    const pin = n.data?.model;
    if (!pin) return n;
    const r = reconcileModelId(pin, data.models);
    if (r === pin) return n;
    if (r) { remapped.add(`${pin} → ${r}`); return { ...n, data: { ...n.data, model: r } }; }
    missing.add(pin);
    return n;
  });
  if (notify && remapped.size) toast('info', fmt(t('import.modelsRemapped'), { list: [...remapped].join('，') }), 9000);
  if (notify && missing.size) toast('info', fmt(t('import.modelsMissing'), { list: [...missing].join('，') }), 10000);
  return out;
}

export type CanvasImportResult = 'imported' | 'cancelled' | { error: string };

export async function importNativeCanvas(file: File, options?: ProjectPlacement & { quiet?: boolean }, pre?: unknown): Promise<CanvasImportResult> {
  const initialCanvas = useProjects.getState().activeId;
  type Backup = PersistedState & { name?: string; kind?: string; format?: string; version?: number; sharedReadonly?: boolean; fileFolders?: string[] };
  const invalid = (message: string) => {
    if (!options?.quiet) toast('error', message, 9000);
    return { error: message };
  };
  let parsed: Backup;
  try {
    parsed = (pre ?? await readPortableJson(file)) as Backup;
  } catch {
    return invalid(t('toast.importFailedJson'));
  }
  if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    return invalid(t('toast.importFailedMissing'));
  }
  if (parsed.version !== undefined && parsed.version !== EXPORT_FORMAT_VERSION) {
    return invalid(t('library.invalidCanvasVersion'));
  }
  if (parsed.format !== undefined || parsed.kind !== undefined ||
      parsed.edges.some(edge => !edge || typeof edge.source !== 'string' || typeof edge.target !== 'string')) {
    return invalid(t('library.invalidCanvasFile'));
  }
  if (!looksLikeCanvasNodes(parsed.nodes)) {
    return invalid(t('toast.importFailedShape'));
  }
  // Side cards are independent Office packages, never capabilities for an
  // existing file, another editor or a path from the importing machine.
  const cardIds = new Set(parsed.nodes.flatMap(n => Array.isArray(n.data.attachments) ? n.data.attachments.map(file => file?.id) : []));
  for (const { data } of parsed.nodes) {
    if (data.sideCards === undefined) continue;
    if (!Array.isArray(data.sideCards)) return invalid(t('library.invalidCanvasFile'));
    for (const file of data.sideCards) {
      if (!file || !file.id || typeof file.id !== 'string' || cardIds.has(file.id)
        || typeof file.name !== 'string' || !/\.(pptx|docx)$/i.test(file.name) || typeof file.type !== 'string'
        || file.officeFileId || file.officeNodeId || file.treePath || file.contentInVault
        || !(typeof file.editedDocxContent === 'string' || typeof file.content === 'string' && file.content)) {
        return invalid(t('library.invalidCanvasFile'));
      }
      cardIds.add(file.id);
    }
  }
  if ((parsed.fileFolders !== undefined && (!Array.isArray(parsed.fileFolders) || parsed.fileFolders.length > 10000 || !parsed.fileFolders.every(validCanvasPath))) ||
      parsed.nodes.some(n => n.data.attachments !== undefined && (!Array.isArray(n.data.attachments) ||
        n.data.attachments.some(a => !a || (a.treePath !== undefined && !validCanvasPath(a.treePath)))))) return invalid(t('library.invalidCanvasFile'));
  if (parsed.sharedReadonly) {
    const ok = await confirmDialog({
      title: t('import.readonlyTitle'),
      message: t('import.readonlyConfirm'),
      confirmLabel: t('common.confirm'),
    });
    if (!ok) return 'cancelled';
  }
  const id = crypto.randomUUID();
  let promptQueues: PersistedState['promptQueues'];
  let reading: ReadingArchive;
  try {
    reading = parsed.sharedReadonly ? {} : readingArchive(parsed);
    promptQueues = await mapPromptResources(importPromptQueues(parsed.promptQueues, id), internAttachment);
  } catch {
    return invalid(t('library.invalidCanvasFile'));
  }
  const importedNodes = parsed.nodes.map(node => node.data.promptGuidance || node.data.queuedGeneration || node.data.promptLatestRun
    ? { ...node, data: { ...node.data, queuedGeneration: undefined, promptLatestRun: undefined,
      promptGuidance: node.data.promptGuidance?.map(record => ({ ...record, target: { ...record.target, projectId: id } })) } } : node);
  const reconciled = await internNodes(await reconcileImportedModels(importedNodes, !options?.quiet));
  // Write in the zustand-persist envelope format so rehydration accepts it.
  await idbSet(projectStorageKey(id), JSON.stringify({
    state: { nodes: stripTransient(reconciled), lastNodeNumber: parsed.lastNodeNumber, edges: normalizeMindMapLinks(reconciled, parsed.edges.map(normalizeConversationEdge)),
      ...reading, ...(Array.isArray(parsed.events) ? { events: parsed.events } : {}), ...(promptQueues && { promptQueues }) },
    version: PERSIST_VERSION,
  }));
  const name = (typeof parsed.name === 'string' && parsed.name.trim()) || file.name.replace(/(?:\.thoughtdag)?\.json$/i, '') || 'Imported canvas';
  try {
    if (parsed.fileFolders?.length && hasCanvasFileHost()) await canvasFiles(id, { op: 'treeRestore', folders: parsed.fileFolders, canvasName: name });
    await adoptImportedProject(id, name, { fileFolders: parsed.fileFolders }, { ...options, activate: false });
  } catch (error) {
    await idbDel(projectStorageKey(id));
    throw error;
  }
  if (options?.activate !== false && useProjects.getState().activeId === initialCanvas) await switchProject(id);
  if (!options?.quiet) toast('success', fmt(t('toast.imported'), { name, n: parsed.nodes.length }));
  return 'imported';
}

export async function importProjectFromFile(file: File, pre?: unknown): Promise<boolean> {
  return (await importNativeCanvas(file, undefined, pre)) === 'imported';
}

// ─── Event-log CSV export (research measurement layer) ──────────
export function exportEventLogCsv(): void {
  const { events } = useStore.getState();
  if (events.length === 0) return;
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const rows = events.map((e) => [e.t, e.op, e.id ?? '', e.d ? esc(JSON.stringify(e.d)) : ''].join(','));
  const csv = ['t,op,id,detail', ...rows].join('\n');
  downloadFile(`${sanitizeFilename(activeProjectName())}.events.csv`, csv, 'text/csv');
  toast('success', fmt(t('toast.exported'), { name: activeProjectName() }));
}

// ─── Markdown export ────────────────────────────────────────────
function nodeToMd(n: ThoughtNode): string {
  const atts = n.data.attachments || [];
  const attachmentLine = atts.length ? `> ${t('export.attachmentsLabel')} ${atts.map(a => a.name).join(', ')}` : '';
  const topic = n.data.mindMap;
  if (topic) {
    if (!topic.body) return `## ${n.data.question}`;
    const body = topic.body.replace(/(!\[[^\]\n]*\]\()#tdag-figure-([1-9]\d*)\)/g, (match, prefix, number) => {
      const image = topic.figures?.[Number(number) - 1];
      return image ? prefix + image.src + ')' : match;
    });
    return `## ${n.data.question}\n\n${body}`;
  }
  if (n.data.stepKind === 'todo') {
    const groups = n.data.todo?.groups.map(group => {
      const items = group.items.map(item => {
        const detail = item.detail?.trim().replace(/\n/g, '\n  ');
        return `- [${item.done ? 'x' : ' '}] ${item.title}${detail ? '\n  ' + detail : ''}`;
      });
      return [group.title && '### ' + group.title, ...items].filter(Boolean).join('\n');
    });
    return [`## ${n.data.displayName || t('todo.name')}`, attachmentLine, ...(groups ?? [n.data.question])]
      .filter(Boolean).join('\n\n');
  }
  if (n.data.stepKind === 'markdown') {
    return attachmentLine ? `${n.data.question}\n\n${attachmentLine}` : n.data.question;
  }
  if (isRunnableKind(n.data.stepKind)) {
    return [`## ${t(`palette.${n.data.stepKind}`)}`, '', fence(runnableRecord(n.data)), ''].join('\n');
  }
  const parts = [`## Q: ${n.data.question}`, ''];
  if (attachmentLine) parts.push(attachmentLine, '');
  parts.push(portableAnswerMarkdown(n.data) || '_(no response)_', '');
  return parts.join('\n');
}

function markdownForEntries(entries: { node: ThoughtNode; excerpt?: string }[], subtitle: string): string {
  const totalTok = entries.reduce((sum, { node, excerpt }) => sum + countTokens(excerpt ?? node.data.question + node.data.response + (node.data.mindMap?.body ?? '')), 0);
  const nodeCount = new Set(entries.map(entry => entry.node.id)).size;
  return [
    `# ${activeProjectName()}`,
    '',
    `> ${subtitle} · exported ${new Date().toISOString().slice(0, 10)} · ${nodeCount} nodes · ~${totalTok} tokens`,
    '',
    entries.map(({ node, excerpt }) => excerpt === undefined ? nodeToMd(node) : portableAnswerMarkdown(node.data, excerpt)).join('\n\n---\n\n'),
  ].join('\n');
}

export function nodesToMarkdown(ordered: ThoughtNode[], subtitle: string): string {
  return markdownForEntries(ordered.map(node => ({ node })), subtitle);
}

// Entry ①: the full context chain of one node (topological, roots first)
export function contextChainMarkdown(nodeId: string): string {
  const { nodes, edges } = useStore.getState();
  const { materials, references, mainline } = partitionContext(nodeId, nodes, edges);
  const entries: { node: ThoughtNode; excerpt?: string }[] = materials.map(node => ({ node }));
  for (const ref of references) {
    const node = ref.source;
    if (!ref.rangeHandle) entries.push({ node });
    else {
      const excerpt = referenceExcerpt(ref);
      if (excerpt) entries.push({ node, excerpt });
    }
  }
  const target = nodes.find(node => node.id === nodeId);
  for (const { id, content } of mindMapReferenceBlocks(target?.data.graphReferenceIds, nodes, edges)) {
    entries.push({ node: nodes.find(node => node.id === id)!, excerpt: content });
  }
  return markdownForEntries([...entries, ...mainline.map(node => ({ node }))], t('export.contextChain'));
}

// Entry ②: a multi-selection, in reading order (top-to-bottom, then left-to-right)
export function selectionMarkdown(selectedIds: string[]): string {
  const { nodes } = useStore.getState();
  const selected = new Set(selectedIds);
  const ordered = nodes
    .filter(node => selected.has(node.id) && node.data.stepKind !== 'frame')
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  return nodesToMarkdown(ordered, t('export.selectedNodes'));
}

export function downloadMarkdown(md: string): void {
  downloadFile(`${sanitizeFilename(activeProjectName())}.md`, md, 'text/markdown');
}
