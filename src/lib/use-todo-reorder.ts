import { useMemo, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isImeComposing } from '../utils';
import { placementIndex } from './magnetic-sort/geometry';
import { useMagneticSort, type MagneticPlacement } from './magnetic-sort/use-magnetic-sort';
import { adjacentTodoSlot, moveTodo, type TodoPick } from './todo-sort';
import type { TodoGroup } from './todo';

function heading(card: HTMLElement) {
  return card.firstElementChild instanceof HTMLElement ? card.firstElementChild : card;
}

function preparePreview(avatar: HTMLElement) {
  avatar.classList.add('todo-drag-preview', 'text-body');
}

/** Two nested surfaces share the scrollport. Only the title that received the
 * press initiates a gesture. Group and item IDs live in separate registries. */
export function useTodoReorder(scroll: RefObject<HTMLDivElement | null>, groups: TodoGroup[], disabled: boolean,
  commit: (groups: TodoGroup[]) => void) {
  const sections = useRef<HTMLDivElement>(null);
  const { top, rows, byGroup, byItem } = useMemo(() => ({
    top: [{ id: 'groups', ids: groups.map(group => group.id) }],
    rows: groups.map(group => ({ id: group.id, ids: group.items.map(item => item.id) })),
    byGroup: new Map(groups.map(group => [group.id, group])),
    byItem: new Map(groups.flatMap(group => group.items.map(item => [item.id, item] as const))),
  }), [groups]);
  const place = (kind: TodoPick['kind'], intent: MagneticPlacement) => {
    const ids = kind === 'group' ? top[0].ids : rows.find(group => group.id === intent.groupId)?.ids;
    if (!ids) return;
    const slot = { groupId: kind === 'group' ? undefined : intent.groupId, index: placementIndex(ids, intent) };
    const next = moveTodo(groups, { kind, id: intent.itemId }, slot);
    if (next !== groups) commit(next);
  };
  const groupSort = useMagneticSort({ rootRef: scroll, groups: top, disabled, previewSource: heading, preparePreview,
    onPlace: intent => place('group', intent) });
  const itemSort = useMagneticSort({
    rootRef: sections, scrollRef: scroll, groups: rows, disabled, previewSource: heading, preparePreview,
    receiverAt: (hit, point) => {
      const element = hit.closest('.todo-group-slot')?.querySelector<HTMLElement>('[data-todo-group-heading]');
      // Include the padding above a header so the source row cannot shift
      // that header while the pointer is crossing the divider.
      if (!element || point.y > element.getBoundingClientRect().bottom) return null;
      return { element, id: element.dataset.todoGroupHeading! };
    },
    onPlace: intent => place('item', intent),
  });

  function byKey(event: KeyboardEvent<HTMLButtonElement>, pick: TodoPick) {
    if (disabled || isImeComposing(event) || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if (itemSort.active || groupSort.active) return;
    const slot = adjacentTodoSlot(groups, pick, event.key === 'ArrowUp' ? -1 : 1);
    if (!slot) return;
    commit(moveTodo(groups, pick, slot));
    requestAnimationFrame(() => {
      const button = scroll.current?.querySelector<HTMLButtonElement>('[data-sort-row="' + CSS.escape(pick.id) + '"]');
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest' });
    });
  }
  const display = groupSort.previewGroups?.[0]?.ids.flatMap(id => byGroup.get(id) ?? []) ?? groups;
  const preview = itemSort.previewGroups && new Map(itemSort.previewGroups.map(group => [group.id, group.ids]));
  return {
    display,
    items: (group: TodoGroup) => preview?.get(group.id)?.flatMap(id => byItem.get(id) ?? []) ?? group.items,
    folded: (group: TodoGroup) => !!group.folded && itemSort.revealedGroupId !== group.id,
    handle: (pick: TodoPick) => disabled ? {} : {
      ...(pick.kind === 'group' ? groupSort : itemSort).handleProps(pick.id),
      'data-sort-row': pick.id, 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => byKey(event, pick),
    },
    events: groupSort.pointerHandlers,
    sectionProps: {
      ...itemSort.pointerHandlers,
      ref: (element: HTMLDivElement | null) => { sections.current = element; groupSort.registerList('groups', element); },
    },
    groupSlot: (id: string) => ({
      ref: (element: HTMLDivElement | null) => {
        groupSort.registerSlot(id, element);
        itemSort.registerList(id, element);
      },
      'data-magnetic-placeholder': groupSort.hiddenId === id || undefined,
      'data-receiving': itemSort.hoverGroupId === id || undefined,
    }),
    groupCard: groupSort.registerCard,
    itemSlot: (id: string) => ({
      ref: (element: HTMLDivElement | null) => itemSort.registerSlot(id, element),
      'data-magnetic-placeholder': itemSort.hiddenId === id || undefined,
    }),
    itemCard: itemSort.registerCard,
  };
}
