import { useStore, stripTransient } from '../store';
import { onBackgroundCanvasIdle } from '../store/canvas-sessions';
import { editedNodesChanged } from '../store/node-measurements';
import { useProjects, beforeSwitchHooks } from '../store/projects';
import { EXPORT_FORMAT_VERSION } from './canvas-export-metadata';
import { isViewerMode } from './viewer';
import type { Attachment, ThoughtNode } from '../types';
import { savedDocxRulerEdges } from './docx-ruler-data';
import { normalizeConversationGraph } from './normalize-graph';
import { documentCopyText, isEditableDocument } from './document-copy';
import { insertedOrigins } from './answer-assets';
import { activityWithoutMediaData } from './activity-media';

// The canvas writes its own source record — the way a runner writes its
// session file — so the why layer can read it whether or not the user
// ever chose a backup folder. Desktop only (the shell owns the disk).
// Slim on purpose: the words and the structure, never attachment bytes.
// Written to <thoughtdag home>/canvases/<projectId>.thoughtdag.json, the
// CLI's default canvas root; removed when the project is deleted.

const DEBOUNCE_MS = 60_000;
const MATERIAL_HEAD = 4000;

/** What the record keeps of an attachment: identity, kind, and the head
 *  of its text — enough to find a paper by its own words; no payload. */
function slimAttachment(a: Attachment): Attachment {
  return {
    id: a.id, name: a.name, type: a.type, size: a.size, content: '',
    ...(a.addedAt ? { addedAt: a.addedAt } : {}),
    ...(isEditableDocument(a) ? { extractedText: documentCopyText(a).slice(0, MATERIAL_HEAD) }
      : a.extractedText ? { extractedText: a.extractedText.slice(0, MATERIAL_HEAD) } : {}),
    ...(a.editedText !== undefined ? { editedText: a.editedText.slice(0, MATERIAL_HEAD) } : {}),
    ...(a.paths ? { paths: a.paths } : {}), ...(a.op ? { op: a.op } : {}),
  };
}

function slimNode(n: ThoughtNode): ThoughtNode {
  const attachments = (n.data.attachments ?? []).map(slimAttachment);
  // Search/index records retain provenance, not replay payloads or image bytes.
  // Full native records remain in the persisted canvas and explicit backups.
  const slimHistory = (history: import('./agents/codex-history').CodexNativeHistory | null | undefined) => history
    ? { ...history, items: [], capture: 'unavailable' as const, reason: 'Replay payloads are omitted from the lightweight canvas index.' } : history;
  return { ...n, data: { ...n.data, attachments,
    ...(n.data.mindMap && { mindMap: { ...n.data.mindMap, bodyDocument: undefined, figures: undefined } }),
    codexHistories: n.data.codexHistories?.map(slimHistory),
    codexVisuals: undefined,
    ...activityWithoutMediaData(n.data, slimAttachment),
    insertedAnswers: insertedOrigins(n.data),
    agentSession: n.data.agentSession ? { ...n.data.agentSession, nativeHistory: slimHistory(n.data.agentSession.nativeHistory) ?? undefined } : undefined,
  } };
}

export function canvasRecordPayload(projectId = useProjects.getState().activeId, graph = useStore.getState()): { projectId: string; json: string } | null {
  const { nodes, edges, events } = graph;
  if (!projectId || nodes.length === 0) return null;
  const meta = useProjects.getState().projects.find((p) => p.id === projectId);
  const json = JSON.stringify(normalizeConversationGraph({
    version: EXPORT_FORMAT_VERSION,
    name: meta?.name ?? 'canvas',
    projectId,
    exportedAt: new Date().toISOString(),
    record: 'thoughtdag-canvas-record',
    nodes: stripTransient(nodes).map(slimNode),
    edges: savedDocxRulerEdges(nodes, edges),
    events,
  }));
  return { projectId, json };
}

let timer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;

/** Write the active canvas's record now (a switch or a shutdown must not
 *  leave a minute of changes behind). */
export async function flushCanvasRecord(): Promise<boolean> {
  if (timer) { clearTimeout(timer); timer = null; }
  dirty = false;
  const bridge = window.desktopCanvas;
  if (!bridge) return false;
  const p = canvasRecordPayload();
  if (!p) return false;
  const r = await bridge.write(p.projectId, p.json).catch(() => ({ ok: false }));
  return !!r.ok;
}

function schedule(): void {
  dirty = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (!dirty) return;
    void flushCanvasRecord().catch((err) => console.warn('[thoughtdag] canvas record write failed:', err));
  }, DEBOUNCE_MS);
}

let started = false;
export function startCanvasRecord(): void {
  if (started || isViewerMode || typeof window === 'undefined' || !window.desktopCanvas) return;
  started = true;
  onBackgroundCanvasIdle((id, graph) => {
    const record = canvasRecordPayload(id, graph);
    if (record) void window.desktopCanvas?.write(id, record.json)
      .catch(err => console.warn('[thoughtdag] background canvas record write failed:', err));
  });
  useStore.subscribe((state, prev) => {
    if (editedNodesChanged(state, prev) || state.edges !== prev.edges || state.events !== prev.events) schedule();
  });
  // leaving a canvas flushes it before the next one loads
  beforeSwitchHooks.push(async () => { if (dirty) await flushCanvasRecord(); });
  window.addEventListener('pagehide', () => { if (dirty) void flushCanvasRecord(); });
  if (import.meta.env.DEV) Object.assign(window, { __canvasRecord: { flush: flushCanvasRecord, payload: canvasRecordPayload } });
}

/** A deleted project takes its record with it — backups the user made are
 *  their own files and stay. */
export async function removeCanvasRecord(projectId: string): Promise<void> {
  await window.desktopCanvas?.remove(projectId).catch(() => undefined);
}
