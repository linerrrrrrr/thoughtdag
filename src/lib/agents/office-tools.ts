import { fmt, t } from '../../i18n';
import { getCanvasStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { Attachment, ThoughtNode } from '../../types';
import { decodeBytes, loadDocumentContent } from '../attachment-vault';
import { condenseGuard } from '../condense-guard';
import { hasNodeFileHost, openNodeFile, saveNodeFile } from '../node-files';
import { managedDocumentFile } from '../managed-document-file';
import { officeRevisionPatch } from '../node-file-edits';
import { attachmentOfficeFormat, hasNativeOfficeSource, officeMime, type OfficeFormat } from '../office-formats';
import { findOfficeSession, refreshOfficeDocumentSnapshot, type OfficeDocumentSession } from '../office-document-session';
import type { OfficeEditorSelection } from '../office-document-client';
import { readDocxStory } from '../office-document-highlights';
import { sideGraph } from '../side-chat-graph';
import { queryDocx } from './office-reading-query';
import { inspectOfficePackage, patchOfficePackage, type OfficeChange, type OfficeInspection } from './office-package';
import { reviewOfficeEdits, type ReviewRow } from './office-review';

interface Inspection {
  nodeId: string;
  file: Attachment;
  revision: string;
  format: OfficeFormat;
  content: string;
  index: OfficeInspection;
  session?: OfficeDocumentSession;
  generation?: number;
  epoch?: number;
  selection?: OfficeEditorSelection;
}
const conflict = () => new Error('The file, draft or selection changed. Read again and obtain a new review.');
const editableSession = (canvas: string, file: Attachment) => {
  const session = findOfficeSession(canvas, file);
  if (session?.status === 'ready' && !session.saving && !session.closing && !session.conflict
    && !session.ackRevision && !session.revoked && !session.pendingInput) return session;
  if (session && (session.status !== 'idle' || session.dirty || session.saving || session.closing)) throw conflict();
};

function describe(input: OfficeChange, basis: Inspection) {
  const target = input.target;
  if (target === 'selection') {
    const selected = basis.selection;
    return [selected?.sheet, selected?.range].filter(Boolean).join('!') || t('officeReview.selection');
  }
  const { overview } = basis.index;
  const n = Number(target.match(/^\w+:(\d+)/)?.[1]);
  if ('sheets' in overview && overview.sheets) return overview.sheets[n - 1].title + '!' + target.split('!')[1];
  if ('slides' in overview) return fmt(t('officeReview.object'), { n, id: target.split('/object:')[1] });
  return fmt(t('officeReview.paragraph'), { n });
}

/** Private to one running Agent turn. The tool receives opaque inspection IDs
 * and field values, never the host capability or a path for writing a draft. */
export function officeTools(canvasId: string, resolve: (n: number) => ThoughtNode, turnId: string, signal?: AbortSignal) {
  const inspections = new Map<number, Inspection>();
  const current = (n: number) => {
    const node = resolve(n);
    const files = node.data.attachments?.filter(a => !a.op);
    if (node.data.stepKind !== 'file' || files?.length !== 1 || !hasNativeOfficeSource(files[0])) {
      throw new Error('Select one accessible native Office file node.');
    }
    return { file: files[0], nodeId: node.id };
  };
  const fresh = (n: number, basis: Pick<Inspection, 'file' | 'nodeId' | 'session' | 'generation' | 'epoch'>, write: boolean) => {
    signal?.throwIfAborted();
    const { file, nodeId } = current(n);
    const session = editableSession(canvasId, file);
    const previous = basis.file;
    if (nodeId !== basis.nodeId || file.id !== previous.id || file.name !== previous.name
      || file.nodeFileRevision !== previous.nodeFileRevision || file.editedDocxRevision !== previous.editedDocxRevision
      || file.editedDocxContent !== previous.editedDocxContent || file.content !== previous.content
      || file.contentVaultId !== previous.contentVaultId || file.contentInVault !== previous.contentInVault
      || file.treePath !== previous.treePath || file.officeFileId !== previous.officeFileId
      || (write && (file.documentFrozen || condenseGuard())) || session !== basis.session
      || basis.generation !== session?.generation || basis.epoch !== session?.epoch) throw conflict();
    return file;
  };

  // Discussion never synchronizes a working file, creates a review, or polls for an editable selection.
  async function passage(n: number, args: Record<string, unknown>, assertTurn: () => void) {
    const { nodeId, file } = current(n);
    if (attachmentOfficeFormat(file) !== 'docx') throw new Error('Passage queries require DOCX.');
    const live = findOfficeSession(canvasId, file);
    if (live?.pendingInput || live?.sourceCheck) throw new Error('Draft pending. No saved text substituted.');
    const session = editableSession(canvasId, file);
    const basis = { nodeId, file, session, epoch: session?.epoch, generation: session?.generation };
    const draft = session?.dirty ? await refreshOfficeDocumentSnapshot(session) : undefined;
    if (session?.dirty && (!draft || session.readingEpoch !== basis.epoch)) throw conflict();
    if (hasNodeFileHost() && file.nodeFileRevision) {
      const disk = await managedDocumentFile({ canvasId, nodeId, nodeNumber: n, attachmentId: file.id,
        name: file.name, treePath: file.treePath }, { op: 'read', knownRevision: file.nodeFileRevision });
      if (!disk || disk.revision !== file.nodeFileRevision) throw conflict();
    }
    const story = (draft && session?.highlightIndex?.story(draft))
      ?? await readDocxStory(draft?.content ?? await loadDocumentContent(file), file.documentHighlights);
    let selected: OfficeEditorSelection | undefined;
    if (args.scope === 'selection') {
      if (!session?.instance?.getSelection) return { status: 'selection unavailable' };
      try { selected = await session.instance.getSelection(); }
      catch (error) {
        return { status: (error as { code?: string })?.code === 'selection-timeout' ? 'selection timed out' : 'selection changed' };
      }
    }
    assertTurn();
    fresh(n, basis, false);
    if (session?.sourceCheck || !!session?.dirty !== !!draft || (draft && session?.readingSnapshot !== draft)) throw conflict();
    const canvas = getCanvasStore(canvasId)!;
    const { nodes, edges } = canvas.getState();
    const branch = sideGraph(nodes, edges).containing.get(turnId);
    const key = JSON.stringify([canvasId, branch?.id ?? turnId, nodeId, file.id, file.officeFileId]);
    const handle = branch?.owner === nodeId && (branch.edge.data?.highlightHandle ?? branch.edge.sourceHandle);
    const prefix = 'ruler/mark/' + encodeURIComponent(file.id) + '/';
    const linked = handle && handle.startsWith(prefix) ? handle.slice(prefix.length) : undefined;
    return queryDocx(story, args, draft ? 'draft' : 'saved', canvas, key, linked, selected?.text);
  }

  async function read(n: number, args: Record<string, unknown>, assertTurn: () => void) {
    if (args.scope !== undefined || args.color !== undefined || args.move !== undefined || args.context !== undefined) {
      return passage(n, args, assertTurn);
    }
    return readFields(n, args, assertTurn);
  }

  // Only a field inspection creates the revision required for a proposal.
  async function readFields(n: number, args: { search?: unknown; offset?: unknown }, assertTurn: () => void) {
    const initial = current(n);
    if (hasNodeFileHost()) await openNodeFile(canvasId, initial.nodeId, initial.file);
    assertTurn();
    const { nodeId, file } = current(n);
    if (initial.file.id !== file.id || nodeId !== initial.nodeId) throw conflict();
    const format = attachmentOfficeFormat(file)!;
    const session = editableSession(canvasId, file);
    const epoch = session?.epoch, generation = session?.generation;
    const draft = session?.dirty ? await refreshOfficeDocumentSnapshot(session) : undefined;
    if (session?.dirty && (!draft || session.readingEpoch !== epoch)) throw conflict();
    const content = draft?.content ?? await loadDocumentContent(file);
    const index = await inspectOfficePackage(format, content);
    const selection = await session?.instance?.getSelection?.().catch(() => undefined);
    const revision = crypto.randomUUID();
    const basis = { nodeId, file, format, session, epoch, generation, revision, content, index, selection };
    assertTurn();
    fresh(n, basis, false);
    inspections.set(n, basis);
    const filter = typeof args.search === 'string' ? args.search.toLowerCase() : '';
    const offset = Number.isSafeInteger(args.offset) && Number(args.offset) >= 0 ? Number(args.offset) : 0;
    const fields = index.fields.filter(item => !filter || item.value.toLowerCase().includes(filter)
      || item.target.toLowerCase().includes(filter));
    const values = fields.slice(offset, offset + 200);
    const selected = selection?.text ? { target: 'selection', value: selection.text, sheet: selection.sheet,
      range: selection.range, page: selection.page, formula: selection.formula } : undefined;
    return { nodeNumber: n, name: file.name, format, revision, frozen: !!file.documentFrozen, editing: !!session,
      unsaved: !!session?.dirty, destination: session ? 'draft' : 'canvas-file',
      selection: selected, editableSelection: !!(selected && session?.instance?.replaceSelection),
      editableParagraph: format === 'docx' && (!session || !!session.instance?.replaceParagraph) && !file.documentFrozen,
      overview: index.overview, fields: values, nextOffset: fields.length > offset + values.length ? offset + values.length : undefined };
  }

  async function propose(input: unknown, assertTurn: () => void) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 100) throw new Error('Supply 1 to 100 proposed edits.');
    const groups = new Map<number, { basis: Inspection; indices: number[] }>();
    const rows: ReviewRow[] = [];
    for (const item of input) {
      if (!item || !Number.isSafeInteger(item.nodeNumber) || typeof item.before !== 'string'
        || typeof item.after !== 'string' || typeof item.target !== 'string' || item.before === item.after
        || item.after.length > 100000 || (item.type && !['text', 'number', 'formula'].includes(item.type))) throw conflict();
      const n = Number(item.nodeNumber);
      const basis = inspections.get(n);
      if (!basis || basis.revision !== item.revision) throw conflict();
      const file = fresh(n, basis, true);
      const field = basis.index.fields.find(f => f.target === item.target);
      if (basis.session) {
        const paragraph = basis.format === 'docx' && basis.session.instance?.replaceParagraph && field?.editable
          && item.before === field.value && (!item.type || item.type === 'text') && !/[\t\r\n]/.test(item.after);
        const selected = basis.session.instance?.replaceSelection && item.target === 'selection' && item.before === basis.selection?.text;
        if ((!paragraph && !selected) || !item.before || !item.after.trim() || groups.has(n)) {
          throw new Error('An open document requires one exact live paragraph or the current native selection. No changes made.');
        }
      } else if (!field?.editable || field.value !== item.before) throw conflict();
      const group = groups.get(n) ?? { basis, indices: [] as number[] };
      if (group.indices.some(i => rows[i].target === item.target)) throw conflict();
      group.indices.push(rows.length);
      groups.set(n, group);
      const projects = useProjects.getState();
      const canvas = projects.activeId !== canvasId && projects.projects.find(project => project.id === canvasId);
      const filename = file.treePath ?? file.name;
      rows.push({ nodeNumber: n, name: canvas ? canvas.name + ' / ' + filename : filename, target: item.target, draft: !!basis.session,
        location: describe(item, basis), before: item.before, after: item.after, type: item.type ?? field?.type, result: field?.result });
    }
    const approved = await reviewOfficeEdits(rows, signal);
    const results = [];
    for (const [n, { basis, indices }] of groups) {
      const changes = indices.filter(i => approved.has(i)).map(i => rows[i]);
      const receipt = { nodeNumber: n, name: basis.file.name, omitted: indices.filter(i => !approved.has(i)).map(i => rows[i].target) };
      if (!changes.length) { results.push({ ...receipt, status: 'cancelled' }); continue; }
      try {
        const guard = () => {
          assertTurn();
          if (inspections.get(n) !== basis) throw conflict();
          return fresh(n, basis, true);
        };
        const file = guard();
        if (basis.session) {
          const editor = basis.session.instance!;
          const [change] = changes;
          if (change.target === 'selection') await editor.replaceSelection!(basis.selection!, change.after);
          else await editor.replaceParagraph!(Number(change.target.slice(2)), change.before, change.after);
        } else {
          const content = await patchOfficePackage(basis.format, basis.content, basis.index, changes);
          guard();
          const patch = await officeRevisionPatch(file, new Blob([decodeBytes(content)], { type: officeMime(basis.format) }));
          await saveNodeFile(canvasId, basis.nodeId, file, content, guard, revision => {
            const state = getCanvasStore(canvasId)?.getState();
            if (!state) throw conflict();
            state.pushHistory();
            state.setAttachmentData(basis.nodeId, file.id, { ...patch, nodeFileRevision: revision });
            state.pushHistory();
          });
        }
        inspections.delete(n);
        results.push({ ...receipt, status: basis.session ? 'applied-to-draft' : 'written-to-canvas',
          applied: changes.map(change => change.target), undo: basis.session ? 'editor' : 'canvas' });
      } catch (error) {
        results.push({ ...receipt, status: 'failed', message: error instanceof Error ? error.message : 'Review the current file.' });
      }
    }
    return { results };
  }
  function inspect(n: number, revision: string) {
    const basis = inspections.get(n);
    if (!basis || basis.revision !== revision || basis.format !== 'docx') throw conflict();
    fresh(n, basis, false);
    return basis;
  }
  return { read, readFields, propose, inspect };
}
