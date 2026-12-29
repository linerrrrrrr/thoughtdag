import { createContext } from 'react';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { Attachment, ThoughtNode } from '../types';
import { countTokens } from '../utils';
import { buildContentNode } from './content';
import type { InsertionTarget } from './canvas-insertion';
import { condenseGuard } from './condense-guard';
import { isViewerMode } from './viewer-mode';
import { effectiveNodeGeometry } from './node-geometry';
import { toast, useUiStore } from './ui-store';
import { t } from '../i18n';
import { importNodeFiles } from './node-file-import';
import { addTodoFiles, emptyTodo, todoFile, todoText, type TodoDocument, type TodoReference } from './todo';

/** Reading controls may change the visible version and folds in a read-only viewer. */
export const TodoPresentation = createContext<(update: (doc: TodoDocument) => TodoDocument) => void>(() => {});

function writable() {
  return !isViewerMode && !useProjects.getState().switching && !condenseGuard();
}

export function importTodoFiles(id: string, input: FileList) {
  if (!writable()) return;
  const files = Array.from(input).filter(todoFile);
  if (!files.length) return toast('info', t('todo.only'));
  if (input.length !== files.length) toast('info', t('todo.some'));
  void importNodeFiles(id, files);
}

export function selectedTodoFiles(nodes: readonly ThoughtNode[], ids: readonly string[]) {
  const selected = new Set(ids);
  return nodes.flatMap(node => node.data.stepKind === 'file' && selected.has(node.id)
    ? node.data.attachments.filter(file => todoFile(file) && !file.isExtracting) : []);
}

/** Selection and placement are independent of the document's list of references. */
export function createTodo(position?: InsertionTarget, sourceIds: string[] = []) {
  if (!writable()) return;
  const state = useStore.getState();
  const node = buildContentNode('todo', { x: 0, y: 0 });
  node.data = addTodoFiles({ ...node.data, todo: emptyTodo() }, selectedTodoFiles(state.nodes, sourceIds));
  if (position) {
    node.position = typeof position === 'function' ? position(node, state.nodes) : position;
  } else {
    const sources = state.nodes.filter(n => sourceIds.includes(n.id));
    const others = state.nodes.filter(n => !n.hidden && n.data.stepKind !== 'frame');
    const anchors = sources.length ? sources : others;
    const x = anchors.length ? Math.max(...anchors.map(n => n.position.x + effectiveNodeGeometry(n).width)) + 72 : 0;
    let y = anchors.length ? Math.min(...anchors.map(n => n.position.y)) : 0;
    for (const other of others.map(n => ({ ...n.position, ...effectiveNodeGeometry(n) })).sort((a, b) => a.y - b.y)) {
      if (other.x < x + node.width + 32 && other.x + other.width + 32 > x && other.y < y + 520 && other.y + other.height + 32 > y) {
        y = other.y + other.height + 48;
      }
    }
    node.position = { x, y };
  }
  state.pushHistory();
  state.setNodes([...state.nodes, node]);
  // Creation ends the source selection. Opening the inspector is a separate canvas gesture.
  state.setSelectedNodeIds([]);
  useStore.getState().pushHistory();
  return node.id;
}

export function changeTodo(id: string, change: (doc: TodoDocument) => TodoDocument, title?: string) {
  if (!writable()) return false;
  const state = useStore.getState();
  const node = state.nodes.find(n => n.id === id && n.data.stepKind === 'todo');
  if (!node) return false;
  const before = node.data.todo ?? emptyTodo();
  const todo = change(before);
  const displayName = title === undefined ? node.data.displayName : title.replace(/\s+/g, ' ').trim() || undefined;
  if (before === todo && displayName === node.data.displayName) return false;
  const question = todoText(todo.groups);
  const data = { ...node.data, todo, displayName, question, tokenCount: countTokens(question) };
  state.pushHistory();
  useStore.setState({ nodes: state.nodes.map(n => n.id === id ? { ...n, data } : n) });
  useStore.getState().pushHistory();
  return true;
}

/** Layout is a presentation change. Preserve the accepted list, open draft and conversation. */
export function setTodoLayout(ids: string[], stacked: boolean) {
  if (!writable()) return;
  const state = useStore.getState();
  const selected = new Set(ids);
  let changed = false;
  const nodes = state.nodes.map(node => {
    const { data } = node;
    if (!selected.has(node.id) || data.stepKind !== 'todo' || !!data.todo?.stacked === stacked) return node;
    changed = true;
    return { ...node, data: { ...data, todo: { ...(data.todo ?? emptyTodo()), stacked } } };
  });
  if (!changed) return;
  state.pushHistory();
  useStore.setState({ nodes });
  useStore.getState().pushHistory();
}

export function includeTodoFiles(id: string, files: readonly Attachment[]) {
  if (!writable()) return;
  const state = useStore.getState(), node = state.nodes.find(n => n.id === id);
  if (!node) return;
  const data = addTodoFiles(node.data, files);
  if (data === node.data) return;
  state.pushHistory();
  useStore.setState({ nodes: state.nodes.map(n => n.id === id ? { ...n, data } : n) });
  useStore.getState().pushHistory();
}

export function openTodoFile(id: string, ref: TodoReference) {
  const nodes = useStore.getState().nodes;
  const hasFile = (n: ThoughtNode) => n.data.attachments.some(file => file.id === ref.fileId);
  const owner = nodes.find(n => n.id === id && hasFile(n));
  if (!owner) return;
  const original = nodes.find(n => n.data.stepKind === 'file' && hasFile(n));
  useUiStore.getState().setReaderNodeId(original?.id ?? owner.id, {
    attachmentId: ref.fileId, page: ref.page, videoTime: ref.seconds,
  });
}
