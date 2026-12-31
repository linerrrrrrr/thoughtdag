import { create } from 'zustand';
import { fmt, t } from '../../i18n';
import type { ThoughtEdge } from '../../types';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { confirmDeletion, toast } from '../../lib/ui-store';
import { isViewerMode } from '../../lib/viewer-mode';
import { createSide, sameSidePassage, sideThreads, type SideSelection } from '../../lib/side-chat';

export type SideMode = 'dock' | 'passage' | 'rail';
export interface SideView {
  owner: string;
  current?: string;
  reading?: true;
  /** A saved card in the rail, or a card being edited alongside the current thread. */
  card?: string;
  studio?: string;
  returnTo?: SideView;
  mode: SideMode;
  child?: string;
  focus?: string;
}

interface SideSession {
  view: SideView | null;
  last: Map<string, string>;
}

export const useSideView = create<SideSession>(() => ({ view: null, last: new Map() }));
export const closeSide = () => useSideView.setState({ view: null });
export const resetSideView = () => useSideView.setState({ view: null, last: new Map() });
export const minimizeSide = (owner: string) => useSideView.setState({ view: { owner, mode: 'rail' } });

export function showSide(owner: string, current: string, mode: 'dock' | 'passage' = 'dock', focus = false, child?: string) {
  useSideView.setState(state => ({
    view: { owner, current, mode, focus: focus ? child ?? current : undefined, child },
    last: new Map(state.last).set(owner, current),
  }));
}

export function sideList(owner: string) {
  const { nodes, edges } = useStore.getState();
  return sideThreads(nodes, edges).filter(thread => thread.surface === owner);
}

/** Only remove the reviewed thread. The graph deletion path keeps nested chats on the canvas. */
export async function deleteSideChat(owner: string, id: string, name: string) {
  const project = useProjects.getState();
  if (isViewerMode || project.switching) return;
  const before = sideList(owner);
  const thread = before.find(item => item.id === id);
  if (!thread || thread.turns.some(({ node }) => node.data.isLoading || node.data.archived)) {
    toast('info', t('sideChat.unavailable'));
    return;
  }
  const ids = thread.turns.map(({ node }) => node.id);
  const nested = before.some(item => item.parent === id);
  const ok = await confirmDeletion({
    title: t('sideChat.delete'),
    message: fmt(t('sideChat.deleteConfirm'), { name }) + (nested ? '\n' + t('sideChat.keepChildren') : ''),
  });
  if (!ok || useProjects.getState().switching || useProjects.getState().activeId !== project.activeId) return;
  const items = sideList(owner);
  const current = items.find(item => item.id === id);
  if (!current || current.owner !== thread.owner || ids.length !== current.turns.length
    || current.turns.some(({ node }, i) => node.id !== ids[i] || node.data.isLoading || node.data.archived)
    || items.some(item => item.parent === id) !== nested) {
    toast('info', t('confirm.deleteScopeChanged'));
    return;
  }
  const view = useSideView.getState().view;
  useStore.getState().batchDelete(ids);
  if (useStore.getState().nodes.some(node => node.id === id) || view?.owner !== owner) return;
  const remaining = sideList(owner);
  if (view.current && !remaining.some(item => item.id === view.current)) {
    const next = remaining[Math.min(items.indexOf(current), remaining.length - 1)];
    if (next) showSide(owner, next.id);
    else minimizeSide(owner);
  } else if (view.child === id && view.current) showSide(owner, view.current);
}

export function askSide(owner: string, selection?: SideSelection, nested?: { source: string; parent: string }) {
  const source = nested?.source ?? owner;
  const existing = selection && sideList(owner).find(item => item.owner === source && item.mark && sameSidePassage(item.mark, selection));
  const id = existing?.id ?? createSide(source, selection);
  if (!id) return;
  window.getSelection()?.removeAllRanges();
  if (nested) showSide(owner, nested.parent, 'dock', true, id);
  else showSide(owner, id, selection ? 'passage' : 'dock', true);
}

// The same control folds one layer at a time, even when a PDF shares the rail.
export function sideFold(view: SideView) {
  if (view.mode === 'rail') return { label: 'sideChat.hideRail', run: closeSide } as const;
  return { label: view.reading || view.card ? 'sideChat.foldPanels' : 'sideChat.hide', run: () => minimizeSide(view.owner) } as const;
}

export function resumeSide(owner: string, reading = false) {
  const { last } = useSideView.getState();
  const items = sideList(owner);
  const target = items.find(item => item.id === last.get(owner)) ?? items.at(-1);
  const card = !target && useStore.getState().nodes.find(n => n.id === owner)?.data.sideCards?.at(-1);
  if (target) showSide(owner, target.id);
  else if (card) useSideView.setState({ view: { owner, mode: 'dock', card: card.id } });
  else if (!reading) askSide(owner);
  // An empty PDF rail still has a reading panel. Opening it must not create a chat.
  else minimizeSide(owner);
}

// Do not scan the full graph once per mounted footer or on every streaming chunk.
interface SideInfo { count: number; detached: boolean; discussions: string[] }
const indices = new WeakMap<ThoughtEdge[], Map<string, SideInfo>>();
const noChats: SideInfo = { count: 0, detached: false, discussions: [] };
function sideIndex(edges: ThoughtEdge[]) {
  const cached = indices.get(edges);
  if (cached) return cached;
  const map = new Map<string, SideInfo>();
  const parent = new Map<string, string>();
  const entry = (id: string) => {
    if (!map.has(id)) map.set(id, { ...noChats, discussions: [] });
    return map.get(id)!;
  };
  for (const edge of edges) if (edge.data?.sideDock && edge.hidden) parent.set(edge.target, edge.source);
  for (const edge of edges) {
    if (edge.data?.sideDock !== 'root') continue;
    const original = edge.data.sideOrigin?.ownerId;
    if (edge.data.sideDiscussionRoot && original) {
      let surface = original;
      for (let i = 0; i < parent.size && parent.has(surface); i++) surface = parent.get(surface)!;
      entry(surface).discussions.push(edge.source);
    }
    if (!edge.hidden) { entry(edge.target).detached = true; continue; }
    let surface = edge.source;
    for (let i = 0; i < parent.size && parent.has(surface); i++) surface = parent.get(surface)!;
    entry(surface).count++;
  }
  indices.set(edges, map);
  return map;
}

export function useSideInfo(id: string) {
  return useStore(s => sideIndex(s.edges).get(id) ?? noChats);
}
