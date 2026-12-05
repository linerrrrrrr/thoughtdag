import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { triggerParadigmCascade } from '../store/streaming';
import { saveContentNodeSource } from './content';
import { isStructuralEdge } from './graph';
import { useUiStore } from './ui-store';
import { nodeDraftKey } from './node-draft-key';

/** Canvas and reader edit one session draft. Only an explicit save can advance a waiting step. */
export function useNoteDraft(id: string, saved: string) {
  const projectId = useProjects(state => state.activeId);
  const key = nodeDraftKey('note', projectId, id);
  const retained = useUiStore(state => state.drafts[key]);
  const canContinueWorkflow = useStore(state => state.edges.some(edge =>
    edge.source === id && isStructuralEdge(edge) && state.nodes.some(node => node.id === edge.target
      && node.data.stepKind === 'prompt' && !node.data.response && !node.data.isLoading && !node.data.generationFailed)));
  const clear = () => useUiStore.getState().setDraft(key, '');
  const save = () => {
    const node = useStore.getState().nodes.find(item => item.id === id);
    if (!node || useProjects.getState().activeId !== projectId) return false;
    const draft = useUiStore.getState().drafts[key] ?? node.data.question;
    const source = draft.trim() ? draft : '';
    if (!saveContentNodeSource(id, 'note', source)) return false;
    clear();
    if (source !== node.data.question) triggerParadigmCascade(useStore.getState, id);
    return true;
  };
  return { value: retained ?? saved, hasDraft: retained !== undefined, canContinueWorkflow,
    change: (value: string) => useUiStore.getState().setDraft(key, value, true), clear, save };
}
