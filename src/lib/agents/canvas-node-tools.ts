import { getCanvasStore } from '../../store';
import type { CanvasStore } from '../../store/canvas-sessions';
import { useProjects } from '../../store/projects';
import { isRunnableKind, type RunnableKind, type ThoughtNode } from '../../types';
import type { ContextMessage } from '../api';
import { condenseGuard } from '../condense-guard';
import { saveContentNodeSource, spawnContentNode } from '../content';
import { resolveNodeNumberReferences } from '../node-numbers';
import { runnableTaskKey, useRunnableTasks } from '../runnable-node';
import { runnableRecord } from '../runnable-record';
import { useUiStore } from '../ui-store';
import { nodeDraftKey } from '../node-draft-key';
import { isViewerMode } from '../viewer';
import { recordAgentSourceEdit } from './source-edits';
import { placeTreeFile } from '../canvas-files';
import { hasNativeOfficeSource } from '../office-formats';
import { validCanvasPath } from '../canvas-file-layout';
import { isFileMaterial, openNodeFile } from '../node-files';
import { isHtmlFile } from '../html-file';
import { qaNodeTool } from './qa-node-tool';
import { mindMapTools } from './mind-map-tools';

type EditableKind = 'markdown' | RunnableKind;
const editableKind = (kind: unknown): kind is EditableKind => kind === 'markdown' || isRunnableKind(kind);
const readableKind = (kind: unknown) => editableKind(kind) || kind === 'file';

// Sample one mounted original at the requested revision. A node may be
// off-screen, collapsed or reloading. Never open a reader or load a URL
// just to answer a metadata request.
function htmlPreview(nodeId: string, attachmentId: string, revision: string) {
  if (typeof document === 'undefined') return { status: 'unavailable' };
  const surfaces = Array.from(document.querySelectorAll<HTMLElement>('[data-html-pages]'))
    .filter(el => el.dataset.htmlNode === nodeId && el.dataset.htmlRevision === revision
      && el.querySelector<HTMLIFrameElement>('iframe[data-html-material]')?.dataset.readingAttachment === attachmentId);
  const surface = surfaces.find(el => !el.querySelector('iframe[data-html-material]:not([data-html-loaded])')) ?? surfaces[0];
  if (!surface) return { status: 'unavailable' };
  const frames = surface.querySelectorAll<HTMLIFrameElement>('iframe[data-html-material]');
  const result = { pages: frames.length, loadedPages: 0, headingsWithReplacementCharacters: 0,
    mathElements: 0, tables: 0, tablesWithHeaders: 0, imagesLoaded: 0, imagesPending: 0, imagesMissing: 0 };
  for (const frame of frames) {
    if (frame.dataset.readingAttachment !== attachmentId || !frame.dataset.htmlLoaded) continue;
    const doc = frame.contentDocument;
    if (doc?.URL !== 'about:srcdoc') continue;
    result.loadedPages++;
    for (const heading of doc.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (heading.textContent?.includes('\uFFFD')) result.headingsWithReplacementCharacters++;
    }
    result.mathElements += doc.querySelectorAll('math').length;
    for (const table of doc.querySelectorAll('table')) {
      result.tables++;
      if (table.querySelector('th')) result.tablesWithHeaders++;
    }
    for (const img of doc.images) {
      if (!img.complete) result.imagesPending++;
      else if (img.naturalWidth) result.imagesLoaded++;
      else result.imagesMissing++;
    }
  }
  return result;
}

function fileNodeResult(node: ThoughtNode) {
  const attachments = node.data.attachments?.filter(isFileMaterial) ?? [];
  const file = attachments[0];
  if (attachments.length !== 1 || !file.treePath || !file.nodeFileRevision) {
    throw new Error('This file node does not have a single available native file.');
  }
  return { nodeNumber: node.data.nodeNumber, kind: 'file' as const, displayName: node.data.displayName ?? '',
    filePath: file.treePath, revision: file.nodeFileRevision, attachmentId: file.id,
    name: file.name, mimeType: file.type, size: file.size, opaqueFile: file.opaqueFile === true };
}

interface ReadVersion {
  revision: string;
  kind: EditableKind;
  source: string;
  displayName: string;
}

/** Bind a tool session to the requesting canvas turn. Only the compiled
 * context, the person's explicit references and this turn's newly created
 * nodes may enter it. Numbers resolve to stable IDs when access is granted. */
export function createCanvasNodeTools(canvasId: string, nodeId: string, question: string, messages: readonly ContextMessage[],
  signal?: AbortSignal, session?: CanvasStore) {
  const original = session ?? getCanvasStore(canvasId);
  if (!original) throw new Error('This canvas turn is no longer available.');
  const allowed = new Set<string>();
  const maps = mindMapTools(canvasId, original, signal);
  const byId = new Map(original.getState().nodes.map(node => [node.id, node]));
  for (const message of messages) {
    const origin = message.canvasSource;
    const id = origin?.nodeId ?? origin?.refSourceId;
    const node = id && byId.get(id);
    if (node && node.data.mindMap && message.role === 'user' && origin?.layer === 'reference'
      && origin.part === 'reference' && origin.refSourceId === node.id) maps.grant(node.id, message.content);
    if (!node || node.data.mindMap || message.role !== 'user') continue;
    if (node.data.stepKind === 'file' && origin?.part === 'attachment') {
      const ids = new Set(origin.attachmentIds ?? (origin.attachmentId ? [origin.attachmentId] : []));
      if (node.data.attachments?.some(attachment => ids.has(attachment.id) && isFileMaterial(attachment))) allowed.add(node.id);
    }
    if (origin?.part === 'attachment') continue;
    // An attachment, summary or highlight excerpt from a node does not
    // expose its full editable body. Match the representation actually sent.
    const data = node.data;
    if (isRunnableKind(data.stepKind) && message.content.includes(runnableRecord(data))) allowed.add(node.id);
    if (data.stepKind === 'markdown' && origin?.layer === 'material' && origin.part === 'question'
      && (message.content === '[Markdown]\n' + data.question || message.content === '[Note]\n' + data.question)) {
      allowed.add(node.id);
    }
  }
  const versions = new Map<string, ReadVersion>();
  const qa = qaNodeTool(canvasId);
  let revisionNumber = 0;

  function currentCanvas() {
    signal?.throwIfAborted();
    const project = useProjects.getState();
    const store = getCanvasStore(canvasId);
    if (isViewerMode || !store || store !== original || (!session && (project.switching || project.activeId !== canvasId))) {
      throw new Error('This canvas turn is no longer available.');
    }
    const state = store.getState();
    const owner = state.nodes.find(node => node.id === nodeId);
    if (!owner) throw new Error('This canvas turn is no longer available.');
    return { state, owner, store };
  }

  function grantReferences(text: string, graphs: { id: string; content: string }[] = []) {
    const { nodes } = currentCanvas().state;
    for (const node of resolveNodeNumberReferences(text, nodes).nodes) allowed.add(node.id);
    for (const graph of graphs) maps.grant(graph.id, graph.content);
  }
  grantReferences(question);

  function read(node: ThoughtNode, kind: EditableKind) {
    const source = node.data.question;
    const displayName = node.data.displayName ?? '';
    let version = versions.get(node.id);
    if (!version || version.source !== source || version.displayName !== displayName || version.kind !== kind) {
      version = { revision: 'r' + ++revisionNumber, kind, source, displayName };
      versions.set(node.id, version);
    }
    return { nodeNumber: node.data.nodeNumber, ...version };
  }

  let office: Promise<ReturnType<typeof import('./office-tools').officeTools>> | undefined;
  const resolveOffice = (number: number) => {
    const node = currentCanvas().state.nodes.find(item => item.data.nodeNumber === number);
    if (!node || !allowed.has(node.id) || node.id === nodeId) throw new Error('Office file unavailable to this turn.');
    return node;
  };

  function execute(name: string, input: unknown, assertTurnCurrent?: () => void) {
    assertTurnCurrent?.();
    const { state, owner, store } = currentCanvas();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a JSON object.');
    const args = input as Record<string, unknown>;
    if (name === 'canvas_read_mindmap' || name === 'canvas_edit_mindmap' || name === 'canvas_research') {
      const requireActive = () => {
        const project = useProjects.getState();
        if (project.activeId !== canvasId || project.switching) throw new Error('Mind map tools require the active canvas.');
      };
      requireActive();
      return maps.execute(name, args, owner, () => { assertTurnCurrent?.(); currentCanvas(); requireActive(); });
    }
    if (name === 'canvas_list_nodes') {
      return { nodes: [...maps.list(), ...state.nodes.filter(node => node.id !== nodeId && !node.data.mindMap
        && ((allowed.has(node.id) && readableKind(node.data.stepKind)) || qa.read(node)))
        .map(({ data }) => ({ nodeNumber: data.nodeNumber, kind: data.stepKind ?? 'qa', displayName: data.displayName ?? '',
          preview: (data.stepKind === 'file' ? data.attachments?.[0]?.name ?? '' : data.question.split('\n', 1)[0]).slice(0, 120) }))] };
    }
    if (name === 'canvas_read_office' || name === 'canvas_propose_office') {
      office ??= import('./office-tools').then(module => module.officeTools(canvasId, resolveOffice, signal));
      const guard = () => { assertTurnCurrent?.(); currentCanvas(); };
      return office.then(async tools => {
        guard();
        return name === 'canvas_read_office' ? tools.read(Number(args.nodeNumber), args, guard) : tools.propose(args.changes, guard);
      });
    }
    const { source, displayName } = args;
    if (source !== undefined && typeof source !== 'string') throw new Error('source must be a string.');
    if (displayName !== undefined && typeof displayName !== 'string') throw new Error('displayName must be a string.');
    if (name === 'canvas_create_node') {
      // A worker may still be completing a turn with the previous tool schema.
      const kind = args.kind === 'note' ? 'markdown' : args.kind;
      const assertCurrent = () => {
        assertTurnCurrent?.();
        const canvas = currentCanvas();
        if (condenseGuard()) throw new Error('Canvas edits are currently locked.');
        return canvas;
      };
      if (kind === 'qa') return qa.insert(args, assertCurrent);
      if ('question' in args || 'answer' in args || 'answerFrom' in args) throw new Error('Question and answer fields require kind=qa.');
      if (kind === 'file') {
        if (source !== undefined) throw new Error('File nodes require filePath and do not accept source. Save the native file first.');
        if (!validCanvasPath(args.filePath)) throw new Error('Supply filePath relative to the visible canvas folder, using forward slashes.');
        assertCurrent();
        return placeTreeFile(canvasId, args.filePath, owner.position, {
          displayName: displayName?.replace(/\s+/g, ' ').trim(), findRoom: true, assertCurrent, signal, session,
        }).then(node => {
          if (!node) throw new Error('The file was not placed on the canvas.');
          allowed.add(node.id);
          return fileNodeResult(node);
        });
      }
      if (args.filePath !== undefined) throw new Error('filePath is only supported for kind=file.');
      if (!editableKind(kind) || typeof source !== 'string') throw new Error('Supply a valid node kind and source.');
      if (condenseGuard()) throw new Error('Canvas edits are currently locked.');
      const id = spawnContentNode(kind, owner.position, {
        question: source, displayName: displayName?.replace(/\s+/g, ' ').trim(), findRoom: true,
      }, store.getState);
      allowed.add(id);
      return read(store.getState().nodes.find(node => node.id === id)!, kind);
    }
    if (name !== 'canvas_read_node' && name !== 'canvas_edit_node') throw new Error('Unknown canvas tool.');
    if (!Number.isSafeInteger(args.nodeNumber) || Number(args.nodeNumber) < 1) throw new Error('Supply a positive integer nodeNumber.');
    const node = state.nodes.find(item => item.data.nodeNumber === args.nodeNumber);
    const kind = node?.data.stepKind;
    const pair = node && qa.read(node);
    if (pair) {
      if (name === 'canvas_edit_node') throw new Error('Q&A nodes cannot be edited with canvas tools.');
      return pair;
    }
    if (!node || node.data.mindMap || !allowed.has(node.id) || node.id === nodeId || !readableKind(kind)) {
      throw new Error('No available node with that number in this turn. Use canvas_list_nodes.');
    }
    if (kind === 'file') {
      if (name === 'canvas_edit_node' && node.data.attachments?.some(hasNativeOfficeSource)) {
        throw new Error('Office documents require canvas_read_office and canvas_propose_office for review.');
      }
      if (name === 'canvas_edit_node') throw new Error('Edit the native file using its filePath (relative to the visible canvas folder). File nodes do not accept source edits.');
      const attachments = node.data.attachments?.filter(isFileMaterial) ?? [];
      if (attachments.length !== 1) throw new Error('This file node does not have a single native file.');
      return openNodeFile(canvasId, node.id, attachments[0]).then(file => {
        assertTurnCurrent?.();
        const live = currentCanvas().state.nodes.find(item => item.id === node.id);
        if (!file || !live || live.data.stepKind !== 'file' || !live.data.attachments?.some(item => item.id === attachments[0].id)) {
          throw new Error('The native file is no longer available.');
        }
        const result = fileNodeResult({ ...live, data: { ...live.data, attachments: live.data.attachments.map(item =>
          item.id === attachments[0].id ? { ...item, treePath: file.relativePath ?? item.treePath, nodeFileRevision: file.revision } : item) } });
        qa.remember(live, result.revision);
        if (!isHtmlFile(attachments[0])) return result;
        const project = useProjects.getState();
        return { ...result, htmlPreview: !project.switching && project.activeId === canvasId
          ? htmlPreview(live.id, result.attachmentId, result.revision) : { status: 'unavailable' } };
      });
    }
    if (!editableKind(kind)) throw new Error('This node does not have an editable source.');
    if (name === 'canvas_read_node') {
      const result = read(node, kind);
      qa.remember(node, result.revision);
      return result;
    }
    if (source === undefined && displayName === undefined) throw new Error('Supply source or displayName to edit.');
    const version = versions.get(node.id);
    if (!version || args.revision !== version.revision || version.source !== node.data.question
      || version.displayName !== (node.data.displayName ?? '') || version.kind !== kind) {
      throw new Error('Read the current node with canvas_read_node and edit against its returned revision.');
    }
    const drafts = useUiStore.getState().drafts;
    if (source !== undefined && source !== node.data.question) {
      const key = kind === 'markdown' ? nodeDraftKey('markdown', canvasId, node.id) : `runnable:${canvasId}:${node.id}`;
      if (drafts[key] !== undefined || node.data.isEditing) throw new Error('This node has an open source edit. Its draft must be resolved first.');
      if (useRunnableTasks.getState().active.has(runnableTaskKey(canvasId, node.id))) throw new Error('This node is running. Retry after the run finishes.');
    }
    if (displayName !== undefined && drafts[nodeDraftKey('node-metadata-title', canvasId, node.id)] !== undefined) {
      throw new Error('This node has an open title edit. Its draft must be resolved first.');
    }
    if (!saveContentNodeSource(node.id, kind, source ?? node.data.question, displayName, state)) throw new Error('Canvas edits are currently locked.');
    const saved = store.getState().nodes.find(item => item.id === node.id)!;
    if (isRunnableKind(kind) && saved.data.question !== node.data.question) {
      recordAgentSourceEdit(canvasId, node.id, node.data.question, saved.data.question);
    }
    return read(saved, kind);
  }

  return { execute, grantReferences };
}
