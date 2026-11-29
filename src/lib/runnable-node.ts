import { create } from 'zustand';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { triggerParadigmCascade } from '../store/streaming';
import type { RunnableKind, ThoughtData } from '../types';
import { t } from '../i18n';
import { countTokens } from '../utils';
import { condenseGuard } from './condense-guard';
import { diskStorageNamespace } from './disk-storage';
import { browserNamespace } from './managed-document-file';
import { toast } from './ui-store';
import { isLocalViewerOrigin, isViewerMode } from './viewer';

// Runs outlive their virtualized canvas cards. Switching canvases, undoing a
// source edit or removing the node cancels the request before a late write.
export const useRunnableTasks = create<{ active: ReadonlyMap<string, AbortController>; available?: boolean }>(() => ({ active: new Map() }));

function isLocalApp() {
  return typeof window !== 'undefined' && !isViewerMode && !window.location.hash.startsWith('#view=')
    && /^https?:$/.test(window.location.protocol) && isLocalViewerOrigin(window.location);
}

let probe: Promise<void> | undefined;

/** Static sites can also be served on loopback. Probe the same-origin host
 * without creating a workspace or executing any code from the canvas. */
export function checkLocalRunner() {
  if (!isLocalApp()) {
    useRunnableTasks.setState({ available: false });
    return;
  }
  if (useRunnableTasks.getState().available || probe) return;
  probe = fetch('/__thoughtdag_run', {
    headers: { 'x-thoughtdag-run': '1' }, credentials: 'same-origin', cache: 'no-store',
  }).then(async response => {
    const info = response.ok && response.headers.get('content-type')?.includes('application/json') && await response.json();
    useRunnableTasks.setState({ available: info?.service === 'thoughtdag-local-runner' && info.version === 1 });
  }).catch(() => useRunnableTasks.setState({ available: false })).finally(() => { probe = undefined; });
}

function updateRunnableNode(id: string, patch: Partial<ThoughtData>) {
  const store = useStore.getState();
  store.pushHistory();
  useStore.setState(state => ({
    nodes: state.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...patch } } : node),
  }));
  store.pushHistory();
}

export function saveRunnableSource(id: string, kind: RunnableKind, source: string) {
  const node = useStore.getState().nodes.find(item => item.id === id);
  if (isViewerMode || useProjects.getState().switching || node?.data.stepKind !== kind || condenseGuard()) return false;
  if (node.data.question !== source) {
    updateRunnableNode(id, { question: source, tokenCount: countTokens(source + '\n' + node.data.response) });
  }
  return true;
}

type Execution = Pick<NonNullable<ThoughtData['runResult']>, 'status' | 'exitCode'> & { output: string };

async function execute(kind: RunnableKind, source: string, canvasId: string, signal: AbortSignal): Promise<Execution> {
  const namespace = diskStorageNamespace();
  const response = await fetch('/__thoughtdag_run', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json', 'x-thoughtdag-run': '1' },
    body: JSON.stringify({ kind, source, canvasId, namespace: namespace === 'browser' ? browserNamespace() : namespace }),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error(t('runnable.localOnly'));
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : t('runnable.failedRequest'));
  if (!result || typeof result.output !== 'string' || !['success', 'error', 'timeout', 'truncated'].includes(result.status)
    || !(result.exitCode === null || Number.isInteger(result.exitCode))) throw new Error(t('runnable.failedRequest'));
  return result;
}

/** Begin only after an explicit click. A suspended editor never calls this. */
export function runRunnableNode(id: string, kind: RunnableKind, source: string): boolean {
  const canvasId = useProjects.getState().activeId;
  const active = useRunnableTasks.getState().active;
  if (!canvasId || active.has(id) || !source.trim() || !isLocalApp() || !useRunnableTasks.getState().available
    || !saveRunnableSource(id, kind, source)) return false;
  const controller = new AbortController();
  const { signal } = controller;
  useRunnableTasks.setState({ active: new Map(active).set(id, controller) });

  const offProject = useProjects.subscribe(project => {
    if (project.activeId !== canvasId || project.switching) controller.abort();
  });
  const offGraph = useStore.subscribe((state, previous) => {
    if (state.nodes === previous.nodes) return;
    const node = state.nodes.find(item => item.id === id);
    if (node?.data.stepKind !== kind || node.data.question !== source) controller.abort();
  });
  void execute(kind, source, canvasId, signal).then(result => {
    if (signal.aborted) return;
    updateRunnableNode(id, {
      response: result.output, responses: [result.output], responseIndex: 0,
      tokenCount: countTokens(source + '\n' + result.output),
      runResult: { source, exitCode: result.exitCode, status: result.status, ranAt: new Date().toISOString() },
    });
    const project = useProjects.getState().projects.find(item => item.id === canvasId);
    if (result.status === 'success' && project?.instantiatedFrom && project.kind !== 'paradigm') {
      triggerParadigmCascade(useStore.getState, id);
    }
  }).catch(error => {
    if (!signal.aborted) toast('error', error instanceof Error ? error.message : t('runnable.failedRequest'));
  }).finally(() => {
    offProject();
    offGraph();
    const remaining = new Map(useRunnableTasks.getState().active);
    remaining.delete(id);
    useRunnableTasks.setState({ active: remaining });
  });
  return true;
}
