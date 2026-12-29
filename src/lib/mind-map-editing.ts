import { create } from 'zustand';
import type { TopicEditingSession } from './mind-map-body';

type TopicState = {
  session: TopicEditingSession | null;
  status: 'loading' | 'ready' | 'unavailable' | 'saving' | 'failed';
  service: boolean;
  publishing: boolean;
};

export const useTopicBodyEdit = create<TopicState>(() =>
  ({ session: null, status: 'loading', service: false, publishing: false }));

export function finishActiveTopic() {
  return useTopicBodyEdit.getState().session?.finish() ?? Promise.resolve(true);
}

// Defer programmatic selection as well as ordinary pointer navigation.
export function deferTopicSelection(project: string | undefined, next: string | null, select: () => void) {
  const { session } = useTopicBodyEdit.getState();
  if (!session || session.projectId !== project || session.id === next) return false;
  void session.finish().then(ok => { if (ok && !useTopicBodyEdit.getState().session) select(); });
  return true;
}
