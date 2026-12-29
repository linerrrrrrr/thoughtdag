import { fmt, t, useI18n } from '../../i18n';
import { getCanvasStore, type CanvasStore } from '../../store/canvas-sessions';
import { downloadFile } from '../export';
import { useTopicEdit } from '../mind-map';
import { mindMapBranchIds } from '../mind-map-layout';
import { confirmIfSensitive } from '../sensitive-scan';
import { confirmDialog, toast, useUiStore } from '../ui-store';
import { applyTopicOperations, currentTopic, requireEditableMap } from './graph';
import { lineageLimit, lineageSnapshot, readLineage } from './interchange';
import { watchTopics } from './lineage';
import { isExploring, useResearch } from './session';

export async function downloadLineage(canvasId: string, id: string) {
  const store = getCanvasStore(canvasId);
  if (!store) return;
  try {
    const state = store.getState();
    const number = currentTopic(state, id).data.nodeNumber;
    const members = mindMapBranchIds(state.edges, id);
    if (!await confirmIfSensitive(state.nodes.filter(node => members.has(node.id)))) return;
    const data = lineageSnapshot(state, id, useI18n.getState().lang, true);
    const { default: JSZip } = await import('jszip');
    const archive = new JSZip();
    archive.file('graph.json', JSON.stringify(data.graph, null, 2));
    archive.file('marks.json', JSON.stringify(data.marks, null, 2));
    downloadFile('lineage-' + number + '.zip', await archive.generateAsync({ type: 'blob' }), 'application/zip');
  } catch { toast('error', t('research.exportFailed')); }
}

export async function confirmLineage(store: CanvasStore, canvasId: string, id: string,
  raw: string, marks?: string, assertCurrent?: () => void) {
  const ready = () => {
    assertCurrent?.();
    requireEditableMap(store, canvasId, id);
    if (isExploring(useResearch.getState().job) || useResearch.getState().permission || useUiStore.getState().confirmRequest) {
      throw new Error('Finish the current action before attaching a lineage.');
    }
  };
  ready();
  const state = store.getState();
  const target = currentTopic(state, id);
  const matches = watchTopics(state, [id]);
  let plan;
  try { plan = readLineage(raw, marks, useI18n.getState().lang); }
  catch { throw new Error(t('research.fileInvalid')); }
  const accepted = await confirmDialog({
    title: t('research.import'),
    excerpt: plan.topics.map(topic => (topic.parent ? '  • ' : '') + topic.title
      + (topic.mark ? ' · ' + t(`research.${topic.mark}`) : '')).join('\n'),
    message: fmt(t('research.confirmImport'), { n: plan.topics.length, links: plan.associations.length,
      name: target.data.question.slice(0, 120) }),
    initialFocus: 'cancel',
    confirmLabel: t('research.attach'),
  });
  if (!accepted) return [];
  ready();
  if (!matches(store.getState())) throw new Error(t('research.changed'));
  const ids = applyTopicOperations(store, canvasId, [{ action: 'lineage', id, plan }]);
  useTopicEdit.setState({ fitRoot: { id, enlarge: true } });
  return ids;
}

export async function attachLineageFiles(canvasId: string, id: string, files: File[]) {
  const store = getCanvasStore(canvasId);
  if (!store || !files.length) return;
  try {
    if (files.length > 2 || files.reduce((sum, file) => sum + file.size, 0) > lineageLimit) throw new Error();
    const marks = files.find(file => file.name.toLowerCase() === 'marks.json');
    const raw = files.find(file => file !== marks);
    if (!raw || (files.length === 2 && !marks)) throw new Error();
    const [graphText, markText] = await Promise.all([raw.text(), marks?.text()]);
    await confirmLineage(store, canvasId, id, graphText, markText);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    toast('error', message === t('research.changed') ? message : t('research.fileInvalid'));
  }
}
