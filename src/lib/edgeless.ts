import { get, updateStoredValue } from './disk-storage';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { boardKey } from './edgeless-key';

type Snapshot = { update: string; assets: { key: string; type: string; data: string }[] };
type Saved = Snapshot & { revision: string };
type Move = { id: string; fromX: number; fromY: number; x: number; y: number };
type Editor = {
  append: (graph: ReturnType<typeof graphCopy>) => number;
  snapshot: () => Promise<Snapshot>;
  positions: () => Move[];
  acknowledge: (moves: Move[]) => void;
};
type Frame = Window & {
  openBoard?: (saved: Saved | undefined, graph: ReturnType<typeof graphCopy>, changed: () => void) => Promise<Editor>;
};

function current(id: string) {
  const state = useProjects.getState();
  return !state.switching && state.activeId === id;
}

// Only copy short plain-text previews, positions and endpoints. Keep file handles and model configuration out.
function graphCopy() {
  const { nodes, edges } = useStore.getState();
  const clip = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + '…' : text;
  return {
    nodes: nodes.filter(n => n.data.stepKind !== 'frame' && !n.data.archived && !n.hidden).map(n => ({
      id: n.id, x: n.position.x, y: n.position.y,
      title: clip(n.data.displayName?.trim() || n.data.question?.trim() || '#' + (n.data.nodeNumber ?? n.id), 100),
      excerpt: clip((n.data.displaySummary ?? n.data.response ?? '').trim(), 240),
    })),
    edges: edges.filter(e => !e.hidden && e.source !== e.target).map(({ source, target }) => ({ source, target })),
  };
}

export type BoardState = 'loading' | 'saved' | 'saving' | 'failed' | 'conflict' | 'unavailable';

// Each frame owns one editor and one serial writer. Never race a close with a
// previous snapshot, or overwrite another window's changes on retry.
export class BoardSession {
  private revision?: string;
  private editor?: Editor;
  private project: string;
  private status: (value: BoardState) => void;
  private timer?: number;
  private version = 0;
  private committed = 0;
  private running?: Promise<boolean>;
  private conflict = false;

  constructor(project: string, status: (value: BoardState) => void) {
    this.project = project;
    this.status = status;
  }

  get dirty() { return this.version !== this.committed; }

  async open(frame: HTMLIFrameElement) {
    const win = frame.contentWindow as Frame;
    const saved = await get<Saved>(boardKey(this.project));
    if (!current(this.project) || !frame.isConnected || !win.openBoard) throw Error('Board unavailable');
    this.revision = saved?.revision;
    this.editor = await win.openBoard(saved, graphCopy(), () => {
      this.version++;
      if (this.conflict) return;
      this.status('saving');
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.flush(), 600);
    });
    if (!this.dirty) this.status('saved');
    else await this.flush();
  }

  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    if (!this.dirty) return Promise.resolve(true);
    if (!this.editor || this.conflict) return Promise.resolve(false);
    this.status('saving');
    this.running = this.write(this.editor).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async write(editor: Editor) {
    try {
      while (this.dirty) {
        const writing = this.version;
        // Nested objects from the editor have a foreign prototype. The disk codec
        // accepts plain objects in the host realm only.
        const snapshot = structuredClone(await editor.snapshot());
        const revision = crypto.randomUUID();
        await updateStoredValue<Saved>(boardKey(this.project), previous => {
          if (previous?.revision !== this.revision || !useProjects.getState().projects.some(p => p.id === this.project)) {
            this.conflict = true;
            throw Error('Board changed elsewhere');
          }
          return { ...snapshot, revision };
        });
        this.revision = revision;
        this.committed = writing;
      }
      this.status('saved');
      return true;
    } catch {
      this.status(this.conflict ? 'conflict' : 'failed');
      return false;
    }
  }

  append() {
    return current(this.project) ? this.editor?.append(graphCopy()) ?? 0 : 0;
  }

  applyPositions() {
    if (!current(this.project) || !this.editor || this.dirty) return 0;
    const state = useStore.getState();
    const moves = new Map(this.editor.positions().map(move => [move.id, move]));
    const applied: Move[] = [];
    const nodes = state.nodes.map(node => {
      const move = moves.get(node.id);
      if (!move || node.draggable === false || node.data.archived || node.data.stepKind === 'frame'
        || node.position.x !== move.fromX || node.position.y !== move.fromY) return node;
      applied.push(move);
      return { ...node, position: { x: move.x, y: move.y } };
    });
    if (applied.length) {
      state.pushHistory();
      state.setNodes(nodes);
      useStore.getState().pushHistory();
      this.editor.acknowledge(applied);
    }
    return applied.length;
  }

  dispose(discard: boolean) {
    clearTimeout(this.timer);
    this.status = () => {};
    if (!discard && this.dirty) void this.flush();
  }
}
