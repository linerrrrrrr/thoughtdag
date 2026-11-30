import { createTwoFilesPatch, OMIT_HEADERS } from 'diff';
import { create } from 'zustand';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';

interface SourceEdit {
  canvasId: string;
  after: string;
  lines: string[];
}

const edits = create<{ byNode: ReadonlyMap<string, SourceEdit> }>(() => ({ byNode: new Map() }));

export function useAgentSourceEdit(canvasId: string | null, nodeId: string, current: string) {
  return edits(state => {
    const edit = state.byNode.get(nodeId);
    return edit && edit.canvasId === canvasId && edit.after === current ? edit : undefined;
  });
}

let watching = false;
function watchCanvas() {
  if (watching) return;
  watching = true;
  useProjects.subscribe((state, previous) => {
    if (state.activeId !== previous.activeId || (state.switching && !previous.switching)) {
      edits.setState({ byNode: new Map() });
    }
  });
  useStore.subscribe((state, previous) => {
    const { byNode } = edits.getState();
    if (!byNode.size || state.nodes === previous.nodes) return;
    const stale = [...byNode.keys()].filter(id =>
      state.nodes.find(node => node.id === id)?.data.question !== byNode.get(id)?.after);
    if (!stale.length) return;
    const remaining = new Map(byNode);
    for (const id of stale) remaining.delete(id);
    edits.setState({ byNode: remaining });
  });
}

/** Called after the live graph accepts an edit. Diff records are local to this canvas session. */
export function recordAgentSourceEdit(canvasId: string, nodeId: string, before: string, after: string) {
  if (before === after || useProjects.getState().activeId !== canvasId) return;
  watchCanvas();
  const patch = createTwoFilesPatch('', '', before, after, undefined, undefined,
    { context: 2, timeout: 50, headerOptions: OMIT_HEADERS });
  // A wholesale replacement can exceed the interactive diff budget. Show both versions in full.
  const lines = patch ? patch.replace(/\n$/, '').split('\n').filter(line =>
    !line.startsWith('\\') || before.endsWith('\n') !== after.endsWith('\n')) : [
    ...(before ? before.split('\n').map(line => '-' + line) : []),
    ...(after ? after.split('\n').map(line => '+' + line) : []),
  ];
  edits.setState(({ byNode }) => ({ byNode: new Map(byNode).set(nodeId, { canvasId, after, lines }) }));
}
