import { stripTransient, useStore } from '../store';
import { useProjects, type ProjectMeta } from '../store/projects';
import type { Attachment } from '../types';
import { validCanvasPath } from './canvas-file-layout';
import { readStoredCanvas } from './canvas-library-files';
import { canvasLibraryPreview, type CanvasLibraryPreview } from './canvas-library-preview';
import { del, get, set, updateStoredValue } from './disk-storage';
import { buildCanvasBackup, EXPORT_FORMAT_VERSION } from './export';
import { normalizeConversationEdge } from './normalize-graph';
import { normalizeMindMapLinks } from './mind-map-context';
import { readPortableJson } from './portable-json';
import { loadPromptQueues } from './prompt-queue/canvas-data';
import { visualSceneKey, type VisualScene } from './visual-frame';

export type OverviewScene = { graph: VisualScene['graph']; center?: VisualScene['center'] };
export type OverviewSource = { name: string; scene: OverviewScene };
export type OverviewItem = { id: string; name: string; preview: CanvasLibraryPreview };
type OverviewIndex = { items: OverviewItem[]; builtInSeen?: true };

export const overviewIndexKey = 'thoughtdag:overview-canvases:v1';
export const overviewSceneKey = (id: string) => `thoughtdag:overview-canvas:v1:${id}`;
const legacyId = 'legacy';
const builtInId = 'overview.default';
const loadPackage = Object.values(import.meta.glob<unknown>('../assets/overview.default.json', { import: 'default' })).at(0);

export class OverviewConflictError extends Error {}
export class OverviewSourceError extends Error {
  readonly code: 'invalid' | 'empty' | 'incomplete';
  constructor(code: OverviewSourceError['code']) {
    super(code);
    this.code = code;
  }
}

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Never resolve a vault ID supplied by a file against the user's own storage.
// Portable backups carry both the original and any saved document revision.
function checkAttachment(file: Attachment) {
  if (!file || !text(file.id) || !text(file.name) || typeof file.type !== 'string'
    || !Number.isSafeInteger(file.size) || file.size < 0
    || (file.treePath !== undefined && !validCanvasPath(file.treePath))) throw new OverviewSourceError('invalid');
  if (file.isExtracting || file.contentInVault || file.contentVaultId !== undefined || file.videoChunks !== undefined
    || typeof file.content !== 'string' || (!file.content && file.size !== 0 && !file.videoParts?.length)
    || (file.videoParts !== undefined && (!file.type.startsWith('video/') || !Array.isArray(file.videoParts)
      || !file.videoParts.length || !file.videoParts.every(text)))
    || ((file.editedDocxRevision !== undefined || file.editedDocxContent !== undefined) && !text(file.editedDocxContent))
    || ((file.pdfFileRevision !== undefined || file.pdfFileContent !== undefined) && !text(file.pdfFileContent))) {
    throw new OverviewSourceError('incomplete');
  }
}

function checkScene(scene: OverviewScene) {
  const { graph, center } = scene;
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges)
    || (center !== undefined && (!center || ![center.x, center.y, center.zoom].every(Number.isFinite) || center.zoom <= 0))) {
    throw new OverviewSourceError('invalid');
  }
  if (!graph.nodes.length) throw new OverviewSourceError('empty');
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const node of graph.nodes) {
    if (!text(node?.id) || nodes.has(node.id) || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)
      || (node.type !== undefined && node.type !== 'thought')
      || !object(node.data) || typeof node.data.question !== 'string'
      || (node.data.response !== undefined && typeof node.data.response !== 'string')
      || (node.data.responses !== undefined && (!Array.isArray(node.data.responses)
        || node.data.responses.some(value => typeof value !== 'string')))
      || (node.data.highlights !== undefined && !Array.isArray(node.data.highlights))
      || (node.data.attachments !== undefined && !Array.isArray(node.data.attachments))
      || (node.data.promptGuidance !== undefined && !Array.isArray(node.data.promptGuidance))) {
      throw new OverviewSourceError('invalid');
    }
    nodes.add(node.id);
    node.data.attachments?.forEach(checkAttachment);
    for (const record of node.data.promptGuidance ?? []) {
      if (!Array.isArray(record?.attachments)) throw new OverviewSourceError('invalid');
      record.attachments.forEach(checkAttachment);
    }
  }
  for (const edge of graph.edges) {
    if (!text(edge?.id) || edges.has(edge.id) || !nodes.has(edge.source) || !nodes.has(edge.target)
      || (edge.sourceHandle != null && typeof edge.sourceHandle !== 'string')
      || (edge.targetHandle != null && typeof edge.targetHandle !== 'string')) {
      throw new OverviewSourceError('invalid');
    }
    edges.add(edge.id);
  }
  if (graph.promptQueues !== undefined) {
    const { queueResources } = loadPromptQueues(graph.promptQueues);
    Object.values(queueResources).forEach(checkAttachment);
  }
  if (graph.officePreviews !== undefined && (!object(graph.officePreviews) ||
    Object.entries(graph.officePreviews).some(([id, pdf]) => !/^[a-f0-9]{64}$/.test(id) || !text(pdf)))) {
    throw new OverviewSourceError('invalid');
  }
  return scene;
}

// Use only the rendering payload. A backup's project ID, working directories,
// event log and reading history do not belong to an independent overview.
function parseSource(value: unknown, fallback: string, packaged = false): OverviewSource {
  if (!object(value)) throw new OverviewSourceError('invalid');
  const overview = value.format === 'thoughtdag-overview';
  if (overview) {
    if (value.version !== 1 || value.id !== builtInId || !value.center || !text(value.name)) throw new OverviewSourceError('invalid');
  } else if (packaged || value.format !== undefined || value.kind !== undefined || value.record !== undefined
    || (value.version !== undefined && value.version !== EXPORT_FORMAT_VERSION)) throw new OverviewSourceError('invalid');
  const graph = (overview ? value.graph : value) as OverviewScene['graph'];
  const center = overview ? value.center as VisualScene['center'] : undefined;
  checkScene({ graph, center });
  // Older single-answer backups have no version array. The renderer expects
  // a string and an array even for a node with no answer yet.
  const nodes = stripTransient(graph.nodes).map(node => {
    const data = node.data;
    const response = data.response ?? '';
    const responses = data.responses ?? (response ? [response] : []);
    return { ...node, type: 'thought' as const, data: {
      ...data, response, responses, responseIndex: data.responseIndex ?? responses.length - 1,
      highlights: data.highlights ?? [], attachments: data.attachments ?? [],
    } };
  });
  const edges = normalizeMindMapLinks(nodes, graph.edges.map(normalizeConversationEdge));
  const { lastNodeNumber, promptQueues, officePreviews } = graph;
  return {
    name: text(value.name) ? value.name.trim() : fallback,
    scene: { graph: { nodes, edges, lastNodeNumber, promptQueues, officePreviews }, center },
  };
}

export async function readOverviewFile(file: File): Promise<OverviewSource> {
  if (!/\.json$/i.test(file.name)) throw new OverviewSourceError('invalid');
  try {
    const fallback = file.name.replace(/(?:\.thoughtdag)?\.json$/i, '').trim() || file.name;
    return parseSource(await readPortableJson(file), fallback);
  } catch (error) {
    if (error instanceof OverviewSourceError) throw error;
    throw new OverviewSourceError('invalid');
  }
}

export async function readOverviewProject(project: ProjectMeta): Promise<OverviewScene> {
  const { activeId, projects, switching } = useProjects.getState();
  const source = projects.find(item => item.id === project.id);
  if (!source || switching) throw new OverviewConflictError();
  // Capture the live graph before awaiting any reads. Background snapshots
  // must not switch the active canvas or advance its editing revision.
  const graph = activeId === source.id ? useStore.getState() : await readStoredCanvas(source.id);
  if (!graph.nodes.length) throw new OverviewSourceError('empty');
  if (graph.nodes.some(node => node.data.isLoading || node.data.attachments?.some(file => file.isExtracting))) {
    throw new OverviewSourceError('incomplete');
  }
  const { nodes, edges, lastNodeNumber, promptQueues } = await buildCanvasBackup(source, graph)
    .catch(() => { throw new OverviewSourceError('incomplete'); });
  return checkScene({ graph: { nodes, edges, lastNodeNumber, promptQueues } });
}

function describe(id: string, name: string, { graph }: OverviewScene): OverviewItem {
  return { id, name, preview: canvasLibraryPreview(graph.nodes, graph.edges) };
}

async function bundledSource() {
  return loadPackage ? parseSource(structuredClone(await loadPackage()), '', true) : undefined;
}

// A release asset is immutable for this build. Reopening the catalog only
// needs its thumbnail, not another copy of its documents.
let bundledItem: OverviewItem | undefined;
async function bundledPreview() {
  if (bundledItem || !loadPackage) return bundledItem;
  const { name, scene } = parseSource(await loadPackage(), '', true);
  bundledItem = describe(builtInId, name, scene);
  return bundledItem;
}

async function legacyScene() {
  const scene = await get<VisualScene>(visualSceneKey);
  return scene?.graph.nodes.length ? checkScene(scene) : undefined;
}

// Only import the old single-scene preference once. Removing its entry never
// deletes the original record and an intentionally empty index stays empty.
export async function loadOverviewItems(legacyName: string): Promise<OverviewItem[]> {
  const stored = await get<OverviewIndex>(overviewIndexKey);
  const hasBuiltIn = stored?.items.some(item => item.id === builtInId);
  if (stored && !hasBuiltIn && (!loadPackage || stored.builtInSeen)) return stored.items;
  const legacy = !stored && await legacyScene();
  const initial = legacy ? [describe(legacyId, legacyName, legacy)] : [];
  const preset = await bundledPreview();
  if (!stored && !initial.length && !preset) return [];
  function reconcile(index: OverviewIndex = { items: initial }): OverviewIndex {
    const prior = index.items.find(item => item.id === builtInId);
    if (!preset) return prior ? { items: index.items.filter(item => item !== prior) } : index;
    if (!prior && index.builtInSeen) return index;
    if (prior && JSON.stringify(prior) === JSON.stringify(preset)) return index;
    const items = prior ? index.items.map(item => item === prior ? preset : item) : [...index.items, preset];
    return { items, builtInSeen: true };
  }
  if (stored && reconcile(stored) === stored) return stored.items;
  return (await updateStoredValue<OverviewIndex>(overviewIndexKey, reconcile)).items;
}

export async function readOverviewScene(item: OverviewItem): Promise<OverviewScene> {
  if (item.id === builtInId) {
    const bundled = await bundledSource();
    if (!bundled) throw new OverviewConflictError();
    return bundled.scene;
  }
  const scene = await get<OverviewScene>(item.id === legacyId ? visualSceneKey : overviewSceneKey(item.id));
  if (!scene) throw new OverviewConflictError();
  return checkScene(scene);
}

export async function readDefaultOverviewScene(): Promise<OverviewScene | undefined> {
  const index = await get<OverviewIndex>(overviewIndexKey);
  if (!index) {
    const legacy = await legacyScene();
    if (legacy) return legacy;
  }
  const first = index?.items.find(item => item.id !== builtInId || !!loadPackage);
  if (first) return readOverviewScene(first);
  if (!index?.builtInSeen) return (await bundledSource())?.scene;
}

async function replaceIndex(current: OverviewItem[], next: OverviewItem[]) {
  await updateStoredValue<OverviewIndex>(overviewIndexKey, stored => {
    const items = stored?.items ?? [];
    if (items.length !== current.length || items.some((item, i) =>
      item.id !== current[i].id || item.name !== current[i].name)) throw new OverviewConflictError();
    return { ...stored, items: next };
  });
}

async function discardCopies(items: OverviewItem[]) {
  await Promise.allSettled(items.filter(item => item.id !== legacyId && item.id !== builtInId)
    .map(item => del(overviewSceneKey(item.id))));
}

export async function appendOverviewCopies(current: OverviewItem[], sources: OverviewSource[], copyLabel: string): Promise<OverviewItem[]> {
  if (!sources.length) return current;
  const names = new Set(current.map(item => item.name));
  const added = sources.map(source => {
    const base = source.name.trim() + copyLabel;
    let name = base, suffix = 2;
    while (names.has(name)) name = `${base} (${suffix++})`;
    names.add(name);
    return describe(crypto.randomUUID(), name, checkScene(source.scene));
  });
  const next = [...current, ...added];
  try {
    for (const [index, item] of added.entries()) await set(overviewSceneKey(item.id), sources[index].scene);
    await replaceIndex(current, next);
    return next;
  } catch (error) {
    // A transport failure can occur after a successful index commit. Never
    // delete a scene until we know that the index does not point to it.
    const saved = await get<OverviewIndex>(overviewIndexKey).catch(() => null);
    if (saved !== null) await discardCopies(added.filter(item => !saved?.items.some(other => item.id === other.id)));
    throw error;
  }
}

export async function saveOverviewOrder(current: OverviewItem[], next: OverviewItem[]): Promise<void> {
  const removed = new Set(current.map(item => item.id));
  for (const item of next) if (!removed.delete(item.id)) throw new OverviewConflictError();
  await replaceIndex(current, next);
  await discardCopies(current.filter(item => removed.has(item.id)));
}
