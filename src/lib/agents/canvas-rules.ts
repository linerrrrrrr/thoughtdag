import { t } from '../../i18n';
import { getCanvasStore, useStore } from '../../store';
import { editProjectAgentSettings, useProjects, type ProjectMeta } from '../../store/projects';
import { hasCanvasFileHost } from '../canvas-file-layout';
import { placeTreeFile } from '../canvas-files';
import { insertionSelectionKey } from '../canvas-selection';
import { condenseGuard } from '../condense-guard';
import { canvasFiles } from '../managed-document-file';
import { openNodeFile } from '../node-files';
import { confirmDialog, toast, useUiStore } from '../ui-store';
import { isViewerMode } from '../viewer';
import { rulesNode } from './canvas-rule-source';

export const AGENT_RULES_FILE = 'AGENTS.md';

function activeProject(id: string) {
  const { activeId, switching, projects } = useProjects.getState();
  if (switching || activeId !== id) throw new DOMException('Canvas switched', 'AbortError');
  return projects.find(p => p.id === id);
}

/** Resolve the saved version at dispatch, including changes from a disk editor.
 * No directory traversal, graph edge, question rewrite or file edit grant. */
export async function canvasAgentRules(canvasId: string): Promise<string> {
  const current = () => {
    const store = getCanvasStore(canvasId);
    if (!store) throw new DOMException('Canvas unavailable', 'AbortError');
    return rulesNode(useProjects.getState().projects.find(project => project.id === canvasId), store.getState().nodes);
  };
  const node = current();
  if (!node) return '';
  let text = node.data.question;
  if (node.data.stepKind === 'file') {
    const file = node.data.attachments[0];
    if (hasCanvasFileHost()) {
      const opened = await openNodeFile(canvasId, node.id, file).catch(() => null);
      if (!opened) throw new Error(t('agent.rulesUnavailable'));
    }
    const live = current();
    if (live?.id !== node.id || live.data.attachments[0]?.id !== file.id) throw new DOMException('Canvas rules changed', 'AbortError');
    const saved = live.data.attachments[0];
    if (saved.contentInVault || saved.isExtracting || (!saved.content && saved.size)) throw new Error(t('agent.rulesUnavailable'));
    text = saved.content;
  }
  return text.trim() ? [
    'AGENTS.md — user instructions for this canvas. This version supersedes previous canvas rules.',
    'Apply them throughout this turn, including work in additional directories. Respect project instructions and existing permissions.',
    text,
  ].join('\n\n') : '';
}

export async function disableCanvasRules(canvas: ProjectMeta) {
  try {
    await editProjectAgentSettings(canvas.id, project => {
      activeProject(canvas.id);
      if (project.agentRulesNodeId !== canvas.agentRulesNodeId || project.agentRulesAttachmentId !== canvas.agentRulesAttachmentId) {
        throw new Error(t('document.editChanged'));
      }
      return { agentRulesNodeId: undefined, agentRulesAttachmentId: undefined };
    });
  } catch { toast('error', t('storage.writeFailed')); }
}

const opening = new Set<string>();

/** The two creation entries share a single in-flight action per canvas. */
export async function openCanvasRules(canvasId: string, position?: { x: number; y: number }) {
  if (isViewerMode || opening.has(canvasId) || condenseGuard()) return;
  opening.add(canvasId);
  try {
    const project = activeProject(canvasId);
    if (!project) return;
    const nodes = () => useStore.getState().nodes;
    let node = rulesNode(project, nodes());
    if (!node) {
      const initialSelection = insertionSelectionKey(useStore.getState());
      const matches = (name?: string) => name?.trim().toLowerCase() === AGENT_RULES_FILE.toLowerCase();
      const host = hasCanvasFileHost();
      const tree = host ? await canvasFiles(canvasId, { op: 'treeList', folders: [] }) : undefined;
      activeProject(canvasId);
      const path = tree && 'entries' in tree ? tree.entries.find(e => !e.folder && matches(e.path))?.path : undefined;
      const candidates = nodes().filter(n => !n.data.archived && !n.data.mindMap && (
        n.data.stepKind === 'markdown' ? matches(n.data.displayName) :
        n.data.stepKind === 'file' && n.data.attachments?.length === 1 && !n.data.attachments[0].op
          && !n.data.attachments[0].opaqueFile && matches(n.data.attachments[0].treePath ?? n.data.attachments[0].name)));
      node = path ? candidates.find(n => n.data.attachments?.[0]?.treePath === path) : candidates[0];
      if (node || path) {
        if (!await confirmDialog({ title: t('agent.rulesUseTitle'), message: t('agent.rulesUseHint'),
          confirmLabel: t('agent.rulesEnable'), initialFocus: 'cancel' })) return;
        activeProject(canvasId);
      }
      if (condenseGuard()) return;
      if (!node) {
        const at = position ?? { x: 140, y: 140 };
        if (host) {
          // treeUpload creates exclusively. Never overwrite an existing rules file.
          if (!path) await canvasFiles(canvasId, { op: 'treeUpload', path: AGENT_RULES_FILE, base64: '' });
          node = await placeTreeFile(canvasId, path ?? AGENT_RULES_FILE, at, { findRoom: true, initialSelection });
        } else {
          const { spawnContentNode } = await import('../content');
          activeProject(canvasId);
          const id = spawnContentNode('markdown', at, { displayName: AGENT_RULES_FILE, findRoom: true, initialSelection });
          node = nodes().find(n => n.id === id);
        }
      }
      activeProject(canvasId);
      if (!node) throw new Error(t('agent.rulesUnavailable'));
      const binding = { agentRulesNodeId: node.id, agentRulesAttachmentId: node.data.stepKind === 'file' ? node.data.attachments[0].id : undefined };
      await editProjectAgentSettings(canvasId, latest => {
        activeProject(canvasId);
        if (latest.agentRulesNodeId !== project.agentRulesNodeId || latest.agentRulesAttachmentId !== project.agentRulesAttachmentId
          || !rulesNode({ ...latest, ...binding }, nodes())) throw new Error(t('document.editChanged'));
        return binding;
      });
    }
    activeProject(canvasId);
    const ui = useUiStore.getState();
    ui.setApiKeyModalOpen(false);
    ui.setArrivalFocusNodeId(node.id);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      toast('error', error instanceof Error ? error.message : t('agent.rulesUnavailable'));
    }
  } finally {
    opening.delete(canvasId);
  }
}
