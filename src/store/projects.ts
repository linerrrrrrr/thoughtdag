import { boardKey } from '../lib/edgeless-key';
import { create } from 'zustand';
import { get as idbGet, set as idbSet, del as idbDel, updateStoredValue } from '../lib/disk-storage';
import { activateCanvas, loadCanvas, useStore } from './index';
import { editedNodesChanged } from './node-measurements';
import type { StoreState } from './types';
import { abortCanvasRuns } from './running-tasks';
import { discardCanvas, getCanvasStore, onBackgroundCanvasIdle } from './canvas-sessions';
import { flushPendingWrites } from '../lib/persistence';
import { finishCanvasGeometry } from '../lib/canvas-geometry-session';
import { resetMemoryWriteCaps } from '../lib/memory';
import { buildRuleOutRuleIn } from '../lib/paradigms/rule-out-rule-in';
import { toast } from '../lib/ui-store';
import { t } from '../i18n';
import type { AgentPermissionMode, AgentRuntime, ThoughtData } from '../types';
import { normalizeConversationGraph } from '../lib/normalize-graph';
import { ensureCanvasWorkspace } from '../lib/canvas-workspace';
import { captureImportedCodexVisuals } from '../lib/codex-visual-host';
import { ensureAgentHost } from '../lib/agents/host';
import { drainPromptImports, reviewPromptReceipts, watchPromptRuns } from './prompt-queues';
import {
  applyLibraryOrganizationUndo, applyProjectFolderMove, applyProjectFolderOrder, applyProjectPlacement, LibraryOrganizationError,
  orderLibraryProjects, type FolderOrderPlacement, type LibraryOrganizationUndo, type LibraryOrganizationUndoStatus, type ProjectOrderPlacement,
} from '../lib/canvas-library-organization';

export { orderLibraryProjects } from '../lib/canvas-library-organization';
export type { FolderOrderPlacement, LibraryOrganizationUndo, LibraryOrganizationUndoStatus, ProjectOrderPlacement } from '../lib/canvas-library-organization';

// Project layer: each canvas persists under its own storage key; this
// module owns the metadata list and the switching choreography.
// Each metadata edit applies to the latest stored catalog across local windows.

const META_KEY = 'thoughtdag:projects';
const LEGACY_KEY = 'thoughtdag';

export const projectStorageKey = (id: string) => `thoughtdag:project:${id}`;

export interface ProjectFolder { id: string; name: string }
export interface ProjectPlacement { folderId?: string | null; activate?: boolean }

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** 'chat' (default) = conversation canvas; 'paradigm' = orchestration view, no LLM. */
  kind?: 'chat' | 'paradigm';
  /** Provenance: which paradigm this run canvas was instantiated from. */
  instantiatedFrom?: { name: string; at: string };
  /** Legacy selection still used by independent embedded harness sessions. */
  agentCwd?: string;
  /** Local canvas metadata, never read from a graph or an imported session. */
  agentDirectories?: string[];
  /** Only the explicitly selected node in this local canvas supplies Agent rules. */
  agentRulesNodeId?: string;
  agentRulesAttachmentId?: string;
  /** Invalidate session permissions on a folder or mode change without exporting paths. */
  agentWorkspaceRevisions?: Partial<Record<AgentRuntime, string>>;
  agentPermissionModes?: Partial<Record<AgentRuntime, AgentPermissionMode>>;
  /** Legacy shared mode and Pi's separately approved locations. */
  agentGuard?: { mode: AgentPermissionMode; allow: string[] };
  /** Archived = hidden from the dropdown and Recent work, data untouched.
      Tidying and destroying are different verbs. */
  archived?: boolean;
  folderId?: string;
  /** A placement-only revision prevents an old undo from overwriting another window's move. */
  folderPlacementRevision?: string;
  fileFolders?: string[];
}

/** Keep an editable canvas open when archiving or deleting the current one. */
async function leaveProjectIfActive(id: string) {
  const { projects, activeId } = useProjects.getState();
  if (id !== activeId) return;
  const [next] = projects.filter(p => p.id !== id && !p.archived).sort((a, b) => b.updatedAt - a.updatedAt);
  if (next) await switchProject(next.id);
  else await createProject('My Canvas');
  if (useProjects.getState().activeId === id) throw new Error(t('library.actionFailed'));
}

export async function setProjectArchived(id: string, archived: boolean): Promise<void> {
  if (archived) await leaveProjectIfActive(id);
  await patchProject(id, { archived });
}

/** Stamp paradigm provenance on a project (persisted with the meta list). */
export async function markInstantiatedFrom(projectId: string, paradigmName: string): Promise<void> {
  await patchProject(projectId, { instantiatedFrom: { name: paradigmName, at: new Date().toISOString() } });
}

interface ProjectsState {
  projects: ProjectMeta[];
  folders: ProjectFolder[];
  projectOrder?: string[];
  activeId: string | null;
  switching: boolean;
}

export const useProjects = create<ProjectsState>(() => ({
  projects: [],
  folders: [],
  activeId: null,
  switching: false,
}));

type ProjectIndex = {
  projects: ProjectMeta[];
  folders?: ProjectFolder[];
  activeId: string;
  /** Optional for older catalogs; updated by every explicit folder reorder. */
  folderOrderRevision?: string;
  /** Optional until the first explicit canvas organization action. */
  projectOrder?: string[];
  projectOrderRevision?: string;
};

async function editIndex(change: (index: ProjectIndex) => ProjectIndex): Promise<ProjectIndex> {
  const saved = await updateStoredValue<ProjectIndex>(META_KEY, current => {
    if (!current) throw new Error('Canvas catalog is unavailable');
    try { return change(current); }
    catch (error) {
      if (error instanceof LibraryOrganizationError) throw new Error(t('library.actionFailed'));
      throw error;
    }
  });
  useProjects.setState({ projects: saved.projects, folders: saved.folders ?? [], projectOrder: saved.projectOrder });
  return saved;
}

function patchProject(id: string, patch: Partial<ProjectMeta>) {
  return editIndex(index => ({
    ...index, projects: index.projects.map(p => p.id === id ? { ...p, ...patch } : p),
  }));
}

export async function refreshProjectIndex(): Promise<void> {
  if (!useProjects.getState().activeId) return;
  const before = useProjects.getState().projects;
  const index = await idbGet<ProjectIndex>(META_KEY);
  // A local edit may have finished while the read was in flight.
  if (index && before === useProjects.getState().projects) {
    useProjects.setState({ projects: index.projects, folders: index.folders ?? [], projectOrder: index.projectOrder });
  }
}

export async function prepareCanvasFolders(projects: ReadonlyArray<Pick<ProjectMeta, 'id' | 'name'>> = useProjects.getState().projects): Promise<void> {
  const results = await Promise.allSettled(projects.map(({ id, name }) => ensureCanvasWorkspace(id, undefined, name)));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) {
    console.error('[thoughtdag] could not prepare canvas workspace:', failure.reason);
    toast('error', t('toast.canvasWorkspaceFailed'));
  }
}

// ─── Boot & migration ───────────────────────────────────────────
// Idempotent write order: ① copy graph data → ② write metadata → ③ delete
// legacy key. A crash between steps re-runs the migration harmlessly.
let bootPromise: Promise<void> | null = null;

/** Older canvases may only contain native file references. Reconcile in the
 * background, without overwriting edits or writing across a project switch. */
async function restoreProjectVisuals(id: string) {
  const original = useStore.getState().nodes;
  const restored = await captureImportedCodexVisuals(original, ensureAgentHost);
  const project = useProjects.getState();
  if (restored === original || project.activeId !== id || project.switching) return;
  const updated = new Map<string, { before: ThoughtData; after: ThoughtData }>();
  restored.forEach((node, i) => {
    if (node !== original[i]) updated.set(node.id, { before: original[i].data, after: node.data });
  });
  useStore.setState(state => ({
    nodes: state.nodes.map(node => {
      const change = updated.get(node.id);
      if (!change || node.data.responses !== change.before.responses || node.data.isLoading
          || node.data.codexVisuals !== change.before.codexVisuals) return node;
      return { ...node, data: { ...node.data, codexVisuals: change.after.codexVisuals } };
    }),
  }));
}

export function bootProjects(): Promise<void> {
  bootPromise ??= (async () => {
    // The graph store also imports project helpers. Subscribe once both modules are initialized.
    useStore.subscribe(touchProjectOnGraphChange);
    onBackgroundCanvasIdle(touchProject);
    watchPromptRuns();
    let meta = await idbGet<ProjectIndex>(META_KEY);
    if (!meta || meta.projects.length === 0) {
      const legacy = await idbGet<string>(LEGACY_KEY); // raw persist envelope string
      const id = crypto.randomUUID();
      const now = Date.now();
      if (legacy) await idbSet(projectStorageKey(id), legacy);
      meta = await updateStoredValue<ProjectIndex>(META_KEY, current => current?.projects.length ? current : {
        projects: [{ id, name: 'My Canvas', createdAt: now, updatedAt: now }], folders: current?.folders ?? [], activeId: id,
      });
      if (legacy) await idbDel(meta.activeId === id ? LEGACY_KEY : projectStorageKey(id));
    }
    if (!meta.projects.some((p) => p.id === meta.activeId)) {
      meta.activeId = meta.projects[0].id;
    }
    useProjects.setState({ projects: meta.projects, folders: meta.folders ?? [], projectOrder: meta.projectOrder, activeId: meta.activeId });
    useStore.persist.setOptions({ name: projectStorageKey(meta.activeId) });
    activateCanvas(meta.activeId);
    await useStore.persist.rehydrate(); // fires onFinishHydration → App gate opens
    if (!useStore.persist.hasHydrated()) throw new Error('Canvas could not be restored.');
    reviewPromptReceipts(meta.activeId);
    void restoreProjectVisuals(meta.activeId).catch(error => console.warn('[thoughtdag] preview recovery failed:', error));
    await prepareCanvasFolders(meta.projects);
    window.addEventListener('focus', () => { void refreshProjectIndex().catch(() => undefined); });
  })().catch(async (e) => {
    console.error('[thoughtdag] project boot failed:', e);
    toast('error', t('toast.projectsLoadFailed'));
    useStore.persist.setOptions({ name: projectStorageKey('recovery') });
    await useStore.persist.rehydrate();
  });
  return bootPromise;
}

// ─── Switching ──────────────────────────────────────────────────
// Hydrate a separate graph before publishing it. Existing runs keep their
// original state and storage key throughout this transition.
let suppressTouch = false;

/** Run before the active canvas is swapped out — the canvas record
 *  flushes here so a switch never loses a minute of changes. */
export const beforeSwitchHooks: Array<() => Promise<void>> = [];

export async function switchProject(id: string): Promise<void> {
  const source = useProjects.getState();
  if (!source.switching && source.activeId !== id && source.projects.some(project => project.id === id)) finishCanvasGeometry(true);
  for (const hook of beforeSwitchHooks) await hook().catch(() => undefined);
  const { activeId, switching, projects } = useProjects.getState();
  if (switching || id === activeId || !projects.some((p) => p.id === id)) return;
  finishCanvasGeometry(true);
  useProjects.setState({ switching: true });
  try {
    if (activeId) await drainPromptImports(activeId);
    await flushPendingWrites();
    const saved = await editIndex(index => index.projects.some(p => p.id === id) ? {
      ...index, activeId: id, projects: index.projects.map(p => p.id === id && p.archived ? { ...p, archived: false } : p),
    } : index);
    if (!saved.projects.some(p => p.id === id)) return;
    const live = getCanvasStore(id);
    const next = live ?? await loadCanvas(projectStorageKey(id));
    if (!next) {
      if (activeId) await editIndex(index => ({ ...index, activeId }));
      toast('error', t('promptQueue.restoreFailed'));
      return;
    }
    resetMemoryWriteCaps(); // a canvas visit is one memory session (#47)
    suppressTouch = true;
    if (live) next.setState(state => ({
      selectedNodeId: null, selectedNodeIds: [],
      nodes: state.nodes.map(n => n.selected || n.data.isEditing || n.data.isEditingResponse
        ? { ...n, selected: false, data: { ...n.data, isEditing: false, isEditingResponse: false,
          questionEditor: undefined, responseEditor: undefined } } : n),
      edges: state.edges.map(e => e.selected ? { ...e, selected: false } : e),
    }));
    // opening IS unarchiving: archived means "hidden from the lists", and
    // a canvas the user just switched to is back in the working set —
    // whether opened from the canvas menu or a source link.
    activateCanvas(id, next);
    useProjects.setState({ activeId: id });
    reviewPromptReceipts(id);
    void restoreProjectVisuals(id).catch(error => console.warn('[thoughtdag] preview recovery failed:', error));
  } finally {
    suppressTouch = false;
    useProjects.setState({ switching: false });
  }
}

// ─── CRUD ───────────────────────────────────────────────────────
export async function createProject(name = 'Untitled', kind: 'chat' | 'paradigm' = 'chat', options?: ProjectPlacement): Promise<string> {
  const id = crypto.randomUUID();
  await registerProject(id, name, kind, undefined, options);
  return id;
}

export async function createProjectFolder(name: string): Promise<string> {
  const folder = { id: crypto.randomUUID(), name: name.trim() };
  if (!folder.name) throw new Error(t('library.actionFailed'));
  await editIndex(index => ({ ...index, folders: [...(index.folders ?? []), folder] }));
  return folder.id;
}

export async function renameProjectFolder(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(t('library.nameRequired'));
  await editIndex(index => {
    const folders = index.folders ?? [];
    const folder = folders.find(item => item.id === id);
    if (!folder) throw new Error(t('library.actionFailed'));
    if (folder.name === trimmed) return index;
    return { ...index, folders: folders.map(item => item.id === id ? { ...item, name: trimmed } : item) };
  });
}

function checkFolder(index: ProjectIndex, folderId: string | null | undefined) {
  if (folderId != null && !index.folders?.some(folder => folder.id === folderId)) throw new Error(t('library.actionFailed'));
}

export async function moveProjectToFolder(id: string, folderId: string | null): Promise<void> {
  await moveProjectToFolderWithUndo(id, folderId);
}

/** The receipt is for the most recent organization action in this UI session. */
export async function moveProjectToFolderWithUndo(id: string, folderId: string | null): Promise<LibraryOrganizationUndo | null> {
  return editProjectPlacement((index, revision) => applyProjectFolderMove(index, id, folderId, revision));
}

/** Undefined keeps membership while sorting a flat view. Folder drops use end;
 * card drops may atomically move to a folder and place before/after its member. */
export async function placeLibraryProject(
  projectId: string,
  folderId: string | null | undefined,
  targetId: string | null,
  placement: ProjectOrderPlacement,
): Promise<LibraryOrganizationUndo | null> {
  return editProjectPlacement((index, revision) => applyProjectPlacement(index, projectId, folderId, targetId, placement, revision));
}

async function editProjectPlacement(
  apply: (index: ProjectIndex, revision: string) => { index: ProjectIndex; undo: LibraryOrganizationUndo | null },
): Promise<LibraryOrganizationUndo | null> {
  const revision = crypto.randomUUID();
  let undo: LibraryOrganizationUndo | null = null;
  await editIndex(index => {
    const result = apply(index, revision);
    // updateStoredValue may retry against a newer catalog. Keep only that attempt's receipt.
    undo = result.undo;
    return result.index;
  });
  return undo;
}

export async function reorderProjectFolder(
  folderId: string, targetId: string, placement: FolderOrderPlacement,
): Promise<LibraryOrganizationUndo | null> {
  const revision = crypto.randomUUID();
  let undo: LibraryOrganizationUndo | null = null;
  await editIndex(index => {
    const result = applyProjectFolderOrder(index, folderId, targetId, placement, revision);
    undo = result.undo;
    return result.index;
  });
  return undo;
}

/** Resolve conflicts without discarding unrelated renames, creations, or graph edits. */
export async function undoLibraryOrganization(undo: LibraryOrganizationUndo): Promise<LibraryOrganizationUndoStatus> {
  const revision = crypto.randomUUID();
  let status: LibraryOrganizationUndoStatus = 'conflict';
  await editIndex(index => {
    const result = applyLibraryOrganizationUndo(index, undo, revision);
    status = result.status;
    return result.index;
  });
  return status;
}

export async function setProjectAgentCwd(id: string, cwd: string | undefined): Promise<void> {
  await patchProject(id, { agentCwd: cwd });
}

type AgentSettings = Pick<ProjectMeta, 'agentDirectories' | 'agentWorkspaceRevisions' | 'agentPermissionModes' | 'agentGuard'
  | 'agentRulesNodeId' | 'agentRulesAttachmentId'>;

/** Apply the change to the latest catalog, including edits made in another window. */
export async function editProjectAgentSettings(id: string, change: (project: ProjectMeta) => AgentSettings): Promise<void> {
  await editIndex(index => {
    if (!index.projects.some(project => project.id === id)) throw new Error(t('library.actionFailed'));
    return { ...index, projects: index.projects.map(project => project.id === id ? { ...project, ...change(project) } : project) };
  });
}

export async function renameProject(id: string, name: string): Promise<void> {
  await patchProject(id, { name });
  await ensureCanvasWorkspace(id, 'rename', name);
}

export async function deleteProject(id: string): Promise<void> {
  await leaveProjectIfActive(id);
  const { removeCanvasDocuments } = await import('../lib/managed-document-file');
  if (useProjects.getState().activeId === id) throw new Error(t('library.actionFailed'));
  discardCanvas(id);
  abortCanvasRuns(id);
  await flushPendingWrites();
  await removeCanvasDocuments(id);
  await idbDel(projectStorageKey(id));
  await idbDel(boardKey(id));
  await editIndex(index => {
    const remaining = index.projects.filter(p => p.id !== id);
    return {
      ...index, projects: remaining, activeId: index.activeId === id ? remaining[0]?.id ?? '' : index.activeId,
      ...(index.projectOrder && { projectOrder: index.projectOrder.filter(projectId => projectId !== id) }),
    };
  });
  // the why layer's copy goes with it (desktop only; a no-op elsewhere)
  void import('../lib/canvas-record').then((m) => m.removeCanvasRecord(id)).catch(() => undefined);
}

// New canvases hydrate an empty key. Imports have already written their graph.
async function registerProject(
  id: string,
  name: string,
  kind: 'chat' | 'paradigm' = 'chat',
  extras?: Partial<Pick<ProjectMeta, 'instantiatedFrom' | 'fileFolders'>>,
  options?: ProjectPlacement,
): Promise<void> {
  const now = Date.now();
  await editIndex(index => {
    checkFolder(index, options?.folderId);
    return {
      ...index, projects: [...index.projects, {
        id, name, createdAt: now, updatedAt: now, kind,
        // Imported graph metadata must never grant host directories or permission modes.
        ...(extras?.instantiatedFrom && { instantiatedFrom: extras.instantiatedFrom }),
        ...(extras?.fileFolders && { fileFolders: extras.fileFolders }),
        ...(options?.folderId && { folderId: options.folderId }),
      }],
      // New canvases append to their custom group without invalidating a
      // receipt for another canvas. Legacy catalogs keep their default sort.
      ...(index.projectOrder && { projectOrder: [...orderLibraryProjects(index.projects, index.projectOrder).map(project => project.id), id] }),
    };
  });
  await prepareCanvasFolders([{ id, name }]);
  if (options?.activate !== false) await switchProject(id);
}

export const adoptImportedProject = registerProject;

// Seed a new paradigm project with the built-in rule-out/rule-in score and
// switch to it (shared by the landing page and the project switcher).
export async function createBuiltinParadigm(lang: 'en' | 'zh'): Promise<void> {
  const { name, nodes, edges } = normalizeConversationGraph(buildRuleOutRuleIn(lang));
  const id = crypto.randomUUID();
  await idbSet(projectStorageKey(id), JSON.stringify({ state: { nodes, edges }, version: 1 }));
  await adoptImportedProject(id, name, 'paradigm');
}

if (import.meta.env.DEV) {
  Object.assign(window, { __projects: useProjects });
}

// ─── updatedAt bookkeeping ──────────────────────────────────────
const touchTimers = new Map<string, ReturnType<typeof setTimeout>>();
function touchProjectOnGraphChange(state: StoreState, prev: StoreState) {
  if (suppressTouch) return;
  if (!editedNodesChanged(state, prev) && state.edges === prev.edges && state.queueEntries === prev.queueEntries) return;
  const { activeId } = useProjects.getState();
  if (activeId) touchProject(activeId);
}

function touchProject(id: string) {
  clearTimeout(touchTimers.get(id));
  touchTimers.set(id, setTimeout(() => {
    touchTimers.delete(id);
    if (!useProjects.getState().projects.some(p => p.id === id)) return;
    void patchProject(id, { updatedAt: Date.now() }).catch(error => console.warn('[thoughtdag] canvas timestamp:', error));
  }, 1000));
}
