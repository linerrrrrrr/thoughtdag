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
import { canvasFileTools, type TurnFiles } from './canvas-file-tools';
import { createCanvasSpatial } from './canvas-spatial';
import { draftModels, executionDetails, finishedDialogue, insertCanvasDraft, loadDraftModels } from './canvas-draft';
import { sideGraph } from '../side-chat-graph';
import { LAYOUT_V_GAP } from '../constants';
import { newQuestionWidth } from '../node-geometry';
import { useCanvasGeometry } from '../canvas-geometry-session';
import { countTokens } from '../../utils';

// Plans have no persistence side effects. Only the commit or a direct legacy
// write needs the two durable write barriers in the native responder.
const writes = new Set(['canvas_edit_mindmap', 'canvas_create_node', 'canvas_create_draft', 'canvas_continue',
  'canvas_edit_node', 'canvas_propose_office', 'canvas_edit_paragraph', 'canvas_apply']);
const pageSize = 20;
function page<T>(values: T[], offset: number) {
  const end = offset + pageSize;
  return { rows: values.slice(offset, end), nextOffset: end < values.length ? end : undefined };
}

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
  signal?: AbortSignal, session?: CanvasStore, turnFiles?: TurnFiles) {
  const original = session ?? getCanvasStore(canvasId);
  if (!original) throw new Error('This canvas turn is no longer available.');
  const allowed = new Set<string>();
  const files = turnFiles && canvasFileTools(canvasId, turnFiles);
  const maps = mindMapTools(canvasId, original, signal);
  const namedQuestions = new Map<string, string>();
  const byId = new Map(original.getState().nodes.map(node => [node.id, node]));
  // A docked conversation can be nested. Placement follows the visible root,
  // never a hidden turn's coordinates or an implicit link to its history.
  const surfaceId = byId.get(nodeId)?.hidden
    ? sideGraph(original.getState().nodes, original.getState().edges).containing.get(nodeId)?.surface ?? nodeId : nodeId;
  const contextIds = new Set<string>();
  for (const message of messages) {
    const origin = message.canvasSource;
    const id = origin?.nodeId ?? origin?.refSourceId;
    const node = id && byId.get(id);
    if (node && origin?.layer !== 'system' && !node.hidden) contextIds.add(node.id);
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
  // Keep geometry access across sends. Draft readback is limited to the
  // exact wording this turn wrote and never covers a later answer or edit.
  const createdDrafts = new Map<string, string | undefined>();
  const ownDraft = (n: ThoughtNode) => n.data.initialDraftText !== undefined
    && n.data.initialDraftText === createdDrafts.get(n.id) && !n.data.question && !n.data.responses.length;
  const grantedGeometry = new Set<string>();
  const grantedEdits = new Set<string>();
  const sourceAllowed = (n: ThoughtNode) => allowed.has(n.id) || (grantedEdits.has(n.id) && editableKind(n.data.stepKind));
  const visible = (n: ThoughtNode) => !n.hidden && !n.data.promptReservation && !n.data.mindMap
    && (n.id === surfaceId || contextIds.has(n.id) || allowed.has(n.id) || createdDrafts.has(n.id) || grantedGeometry.has(n.id) || !!qa.read(n));
  let operations: Promise<ReturnType<typeof import('./canvas-operations').canvasOperations>> | undefined;
  let revisionNumber = 0;

  function currentCanvas() {
    signal?.throwIfAborted();
    const project = useProjects.getState();
    const store = getCanvasStore(canvasId);
    if (isViewerMode || useUiStore.getState().explicitContextOnly || !store || store !== original || (!session && (project.switching || project.activeId !== canvasId))) {
      throw new Error('This canvas turn is no longer available.');
    }
    const state = store.getState();
    const owner = state.nodes.find(node => node.id === surfaceId);
    if (!owner || surfaceId !== nodeId && sideGraph(state.nodes, state.edges).containing.get(nodeId)?.surface !== surfaceId) {
      throw new Error('This canvas turn is no longer available.');
    }
    return { state, owner, store };
  }

  function grantReferences(text: string, graphs: { id: string; content: string }[] = []) {
    const { nodes } = currentCanvas().state;
    for (const graph of graphs) maps.grant(graph.id, graph.content);
    for (const node of resolveNodeNumberReferences(text, nodes, currentCanvas().state.edges).nodes) {
      if (node.data.mindMap) continue;
      allowed.add(node.id);
      if (node.id !== nodeId && !node.data.attachments?.some(isFileMaterial)) namedQuestions.set(node.id, node.data.question);
    }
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
  let paragraphs: Promise<ReturnType<typeof import('./canvas-paragraphs').paragraphTools>> | undefined;
  const resolveOffice = (number: number) => {
    const node = currentCanvas().state.nodes.find(item => item.data.nodeNumber === number);
    if (!node || (!allowed.has(node.id) && !grantedEdits.has(node.id)) || node.id === nodeId) throw new Error('Office file unavailable to this turn.');
    return node;
  };
  function turnOfficeTools() {
    office ??= import('./office-tools').then(module => module.officeTools(canvasId, resolveOffice, nodeId, signal));
    return office;
  }

  async function execute(name: string, input: unknown, assertTurnCurrent?: () => void) {
    // A running turn can precede the first opening of the model picker.
    // Re-resolve every canvas reference after discovery, including the anchor.
    const followUp = name === 'canvas_continue';
    if (name === 'canvas_models' || name === 'canvas_create_draft' || followUp) {
      assertTurnCurrent?.();
      currentCanvas();
      await loadDraftModels((input as { kind?: unknown } | null)?.kind);
    }
    assertTurnCurrent?.();
    const { state, owner, store } = currentCanvas();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a JSON object.');
    const args = input as Record<string, unknown>;
    const placeFile = async (path: string, displayName?: string) => {
      const assertCurrent = () => {
        assertTurnCurrent?.();
        currentCanvas();
        if (condenseGuard()) throw new Error('Canvas edits are currently locked.');
      };
      assertCurrent();
      const node = await placeTreeFile(canvasId, path, owner.position, {
        displayName: displayName?.replace(/\s+/g, ' ').trim(), findRoom: true, initialSelection: null, assertCurrent, signal, session,
      });
      if (!node) throw new Error('The file was not placed on the canvas.');
      allowed.add(node.id);
      return node;
    };
    // The direct turn-scoped file tool takes action. canvas_call uses mode
    // for tree operations, which must still go through plan and review.
    if (name === 'canvas_files' && Object.hasOwn(args, 'action')) {
      if (!files) throw new Error('File tools are unavailable for this turn.');
      const current = () => {
        assertTurnCurrent?.();
        const canvas = currentCanvas();
        if (canvas.owner.data.nodeNumber !== turnFiles.nodeNumber) throw new Error('The canvas node changed.');
        return canvas.state.nodes;
      };
      current();
      return files(args, current, placeFile);
    }
    if (followUp) {
      if (!Number.isSafeInteger(args.nodeNumber) || typeof args.question !== 'string' || !args.question.trim()) {
        throw new Error('Supply a parent node number and a question.');
      }
      name = 'canvas_create_draft';
    }
    if (name === 'canvas_read_mindmap' || name === 'canvas_edit_mindmap' || name === 'canvas_research') {
      const requireActive = () => {
        const project = useProjects.getState();
        if (project.activeId !== canvasId || project.switching) throw new Error('Mind map tools require the active canvas.');
      };
      requireActive();
      return maps.execute(name, args, owner, () => { assertTurnCurrent?.(); currentCanvas(); requireActive(); });
    }
    const { offset = 0 } = args;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Supply a nonnegative integer offset.');
    if (name === 'canvas_models') return draftModels(args.kind, offset);
    if (name === 'canvas_context') {
      // Use the original message mapping, never infer a past prompt from the live graph.
      const { rows, nextOffset } = page(messages.filter(m => m.canvasSource && m.canvasSource.layer !== 'system'), offset);
      return { sources: rows.map(({ canvasSource, content }) => {
        const { nodeId, refSourceId, layer, part, chapterHandle, highlightHandle } = canvasSource!;
        const source = byId.get(refSourceId ?? nodeId ?? '');
        return { nodeNumber: source?.data.nodeNumber, layer, part, excerpt: !!(chapterHandle || highlightHandle),
          estimatedTextTokens: countTokens(content) };
      }), nextOffset };
    }
    if (name === 'canvas_geometry' || name === 'canvas_relations' || name === 'canvas_placement' || name === 'canvas_create_draft') {
      const spatial = createCanvasSpatial(state.nodes);
      const resolve = (number: unknown) => {
        const node = number === undefined ? owner : state.nodes.find(n => n.data.nodeNumber === number);
        if (!node || !visible(node)) throw new Error('Node unavailable in this turn. Check canvas_geometry.');
        return node;
      };
      if (name === 'canvas_geometry') {
        const numbers = args.nodeNumbers;
        if (numbers !== undefined && (!Array.isArray(numbers) || !numbers.length || numbers.length > pageSize
          || !numbers.every(n => Number.isSafeInteger(n) && n > 0))) throw new Error('Supply 1 to 20 node numbers.');
        const { rows, nextOffset } = page(numbers ? numbers.map(resolve) : state.nodes.filter(n => n.data.nodeNumber && visible(n)), offset);
        const selected = new Set(state.selectedNodeIds);
        return { ownerNumber: owner.data.nodeNumber, fromSideChat: surfaceId !== nodeId, nodes: rows.map(n => ({
          nodeNumber: n.data.nodeNumber, kind: n.data.stepKind ?? (n.data.initialDraftText !== undefined ? 'draft' : 'qa'),
          selected: selected.has(n.id) || n.id === state.selectedNodeId, ...spatial.geometry(n),
        })), nextOffset };
      }
      if (name === 'canvas_relations') return spatial.relations(resolve(args.nodeNumber), state.edges, visible, offset);
      const { side = followUp ? 'bottom' : 'right', gap = LAYOUT_V_GAP, inherit = followUp, x, y } = args;
      const keys = ['side', 'gap', 'x', 'y', ...(followUp ? ['nodeNumber'] : ['anchorNumber', 'inherit'])];
      if (name === 'canvas_create_draft') keys.push('kind', 'question', 'displayName', 'model', 'effort', 'fast');
      if (Object.keys(args).some(key => !keys.includes(key)) || typeof inherit !== 'boolean'
        || (side !== 'right' && side !== 'left' && side !== 'top' && side !== 'bottom')
        || typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0 || gap > 10000) throw new Error('Invalid draft or placement arguments.');
      const anchor = resolve(followUp ? args.nodeNumber : args.anchorNumber);
      if (followUp && (!anchor.data.question || !finishedDialogue(anchor.data))) throw new Error('Continue from an existing finished dialogue.');
      if (inherit && anchor.connectable === false) throw new Error('This node cannot be connected.');
      const width = newQuestionWidth(inherit ? anchor : undefined);
      const absolute = x !== undefined || y !== undefined;
      if (absolute && (args.side !== undefined || args.gap !== undefined || ![x, y].every(v => typeof v === 'number' && Math.abs(v) <= 1e7))) {
        throw new Error('Supply x and y together, without side or gap.');
      }
      const reserved = absolute ? { x: Number(x), y: Number(y), width, height: 800 } : spatial.placement(anchor, width, side, gap);
      const plan = { anchorNumber: anchor.data.nodeNumber, ...(absolute ? {} : { side, gap }), inherit, reserved };
      if (name === 'canvas_placement') return plan;
      const gesture = useCanvasGeometry.getState().session;
      if (condenseGuard() || (gesture && (!gesture.canvasId || gesture.canvasId === canvasId))) throw new Error('Canvas edits are currently locked.');
      const created = insertCanvasDraft({ ...args, inherit }, store, anchor, reserved);
      createdDrafts.set(created.id, created.data.initialDraftText);
      return { ...plan, nodeNumber: created.data.nodeNumber, ...executionDetails(created.data), visible: !created.hidden,
        sent: false, questionLength: created.data.initialDraftText?.length };
    }
    if (name === 'canvas_list_nodes') {
      const { rows, nextOffset } = page([...maps.list(), ...state.nodes.filter(node => node.id !== nodeId && !node.data.mindMap
        && ((sourceAllowed(node) && readableKind(node.data.stepKind)) || qa.read(node))).map(({ data }) => ({ nodeNumber: data.nodeNumber, kind: data.stepKind ?? 'qa', displayName: data.displayName?.slice(0, 120) ?? '',
          preview: (data.stepKind === 'file' ? data.attachments?.[0]?.name ?? '' : data.question.split('\n', 1)[0]).slice(0, 120) }))], offset);
      return { nextOffset, nodes: rows };
    }
    if (name === 'canvas_read_paragraphs' || name === 'canvas_edit_paragraph') {
      const guard = () => {
        assertTurnCurrent?.();
        const project = useProjects.getState();
        if (project.switching || project.activeId !== canvasId) throw new Error('Return to the original canvas and read the paragraph again.');
        return currentCanvas().state;
      };
      guard();
      paragraphs ??= Promise.all([import('./canvas-paragraphs'), turnOfficeTools()]).then(([module, documents]) =>
        module.paragraphTools(canvasId, resolveOffice, documents, signal));
      return (await paragraphs)(name, args, guard);
    }
    if (name === 'canvas_read_office' || name === 'canvas_propose_office') {
      const guard = () => { assertTurnCurrent?.(); currentCanvas(); };
      return turnOfficeTools().then(async tools => {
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
        return placeFile(args.filePath, displayName).then(fileNodeResult);
      }
      if (args.filePath !== undefined) throw new Error('filePath is only supported for kind=file.');
      if (!editableKind(kind) || typeof source !== 'string') throw new Error('Supply a valid node kind and source.');
      if (condenseGuard()) throw new Error('Canvas edits are currently locked.');
      const id = spawnContentNode(kind, owner.position, {
        question: source, displayName: displayName?.replace(/\s+/g, ' ').trim(), findRoom: true, initialSelection: null,
      }, store.getState);
      allowed.add(id);
      const created = read(store.getState().nodes.find(node => node.id === id)!, kind);
      return { ...created, source: undefined, sourceLength: created.source.length };
    }
    if (name !== 'canvas_read_node' && name !== 'canvas_edit_node') {
      operations ??= import('./canvas-operations').then(({ canvasOperations }) => canvasOperations({
        canvasId, nodeId, surfaceId, currentCanvas, signal, visible, grantedGeometry, grantedEdits, messages,
        ownDraft, ownText: n => !!qa.read(n) || (sourceAllowed(n) && editableKind(n.data.stepKind)),
        created: n => {
          if (editableKind(n.data.stepKind) || n.data.stepKind === 'file') allowed.add(n.id);
          else createdDrafts.set(n.id, n.data.initialDraftText);
        },
      }));
      return (await operations)(name, input, assertTurnCurrent);
    }
    if (!Number.isSafeInteger(args.nodeNumber) || Number(args.nodeNumber) < 1) throw new Error('Supply a positive integer nodeNumber.');
    const node = state.nodes.find(item => item.data.nodeNumber === args.nodeNumber);
    const kind = node?.data.stepKind;
    if (name === 'canvas_read_node' && args.questionOnly) {
      if (args.metadataOnly || !node || !namedQuestions.has(node.id) || namedQuestions.get(node.id) !== node.data.question || node.data.attachments?.some(isFileMaterial)) {
        throw new Error('Only unchanged, explicitly named questions without file attachments are available.');
      }
      return { nodeNumber: node.data.nodeNumber, question: node.data.question };
    }
    const pair = node && qa.read(node);
    if (pair) {
      if (name === 'canvas_edit_node') throw new Error('Q&A nodes cannot be edited with canvas tools.');
      return args.metadataOnly ? { ...pair, question: undefined, answer: undefined, answerLength: pair.answer.length } : pair;
    }
    if (!node || node.data.mindMap || !sourceAllowed(node) || node.id === nodeId || !readableKind(kind)) {
      throw new Error('No available node with that number in this turn. Use canvas_list_nodes.');
    }
    if (kind === 'file') {
      if (name === 'canvas_edit_node' && node.data.attachments?.some(hasNativeOfficeSource)) {
        throw new Error('Office documents require canvas_read_office and canvas_propose_office for review.');
      }
      if (name === 'canvas_edit_node') throw new Error('File nodes do not accept source edits. For a document use canvas_read_paragraphs or canvas_read_office first.');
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
      return args.metadataOnly ? { ...result, source: undefined, sourceLength: result.source.length } : result;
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
    const receipt = read(saved, kind);
    return { ...receipt, source: undefined, sourceLength: receipt.source.length };
  }

  return { execute, grantReferences, isWrite: (name: string) => writes.has(name) };
}
