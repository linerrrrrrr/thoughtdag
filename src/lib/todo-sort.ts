import type { TodoGroup } from './todo';

export type TodoPick = { kind: 'group' | 'item'; id: string };
/** Position in the destination after excluding the moving row. */
export interface TodoSlot { groupId?: string; index: number }

function insert<T>(rows: T[], index: number, value: T) {
  return [...rows.slice(0, index), value, ...rows.slice(index)];
}

export function moveTodo(groups: TodoGroup[], pick: TodoPick, slot: TodoSlot) {
  if (pick.kind === 'group') {
    const from = groups.findIndex(g => g.id === pick.id);
    if (from < 0 || slot.groupId || slot.index === from || slot.index < 0 || slot.index >= groups.length) return groups;
    return insert(groups.filter(g => g.id !== pick.id), slot.index, groups[from]);
  }
  const source = groups.find(g => g.items.some(i => i.id === pick.id));
  const destination = groups.find(g => g.id === slot.groupId);
  if (!source || !destination) return groups;
  const from = source.items.findIndex(i => i.id === pick.id);
  const same = source === destination;
  if ((same && from === slot.index) || slot.index < 0 || slot.index > destination.items.length - Number(same)) return groups;
  const rest = source.items.filter(i => i.id !== pick.id);
  return groups.map(group => {
    if (group === destination) return { ...group, folded: false,
      items: insert(same ? rest : group.items, slot.index, source.items[from]) };
    if (group === source) return { ...group, items: rest };
    return group;
  });
}

export function adjacentTodoSlot(groups: TodoGroup[], pick: TodoPick, delta: -1 | 1): TodoSlot | undefined {
  if (pick.kind === 'group') {
    const index = groups.findIndex(g => g.id === pick.id);
    if (index >= 0 && groups[index + delta]) return { index: index + delta };
    return;
  }
  const index = groups.findIndex(g => g.items.some(item => item.id === pick.id));
  if (index < 0) return;
  const group = groups[index];
  const pos = group.items.findIndex(item => item.id === pick.id) + delta;
  if (pos >= 0 && pos < group.items.length) return { groupId: group.id, index: pos };
  const next = groups[index + delta];
  if (next) return { groupId: next.id, index: delta === 1 ? 0 : next.items.length };
}
