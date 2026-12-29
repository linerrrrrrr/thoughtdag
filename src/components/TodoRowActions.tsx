import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FilePenLine, Pencil, Trash2 } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { nodeDraftKey } from '../lib/node-draft-key';
import type { TodoGroup, TodoItem } from '../lib/todo';
import { useUiStore } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useSessionDraft } from '../lib/use-session-draft';
import { useProjects } from '../store/projects';
import { isImeComposing } from '../utils';
import './CanvasFilesPanel.css';

export interface TodoActions {
  anchor: HTMLButtonElement;
  scrollTop: number;
  group: TodoGroup;
  item?: TodoItem;
}

export function TodoRowMenu({ id, actions, close, rename, edit, remove }: {
  id: string; actions: TodoActions; close: () => void; rename: () => void; edit: () => void; remove: () => void;
}) {
  const t = useT();
  const { anchor, group, item } = actions;
  const trigger = useRef(anchor);
  const menu = useRef<HTMLDivElement>(null);
  const row = item ?? group;
  useDismissableLayer({ open: true, refs: [trigger, menu], restoreFocusRef: trigger,
    dismissOnFocusOutside: true, dismissOnRightClickOutside: true, onDismiss: close });
  useLayoutEffect(() => {
    const panel = menu.current;
    if (!panel) return;
    const stop = followAnchoredMenu(anchor, panel, 'end');
    panel.querySelector('button')?.focus({ preventScroll: true });
    return stop;
  }, [anchor]);
  const run = (action?: () => void) => {
    close();
    anchor.focus({ preventScroll: true });
    action?.();
  };
  return createPortal(<div ref={menu} id={id} role="menu" data-todo-row-menu data-context-menu="anchor" data-selection-menu
    data-cursor="neutral" data-type-surface="portal" data-export-omit
    className="canvas-file-menu text-control nodrag nopan nowheel"
    aria-label={fmt(t('todo.rowActions'), { title: row.title || t('todo.ungrouped') })}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onKeyDown={e => { navigateActionMenu(e, () => run()); if (e.key !== 'Tab') e.stopPropagation(); }}>
    <button type="button" role="menuitem" data-task-edit={row.id} onClick={() => run(rename)}>
      <Pencil size={16} />{t('todo.renameRow')}</button>
    {item && <button type="button" role="menuitem" data-edit-detail={item.id} onClick={() => run(edit)}>
      <FilePenLine size={16} />{t('todo.editDetail')}</button>}
    <button type="button" role="menuitem" data-divider className="object-action-danger" data-task-delete={row.id}
      onClick={() => run(remove)}><Trash2 size={16} />{t('common.delete')}</button>
  </div>, document.body);
}

export function TodoDetailEditor({ id, item, draftId, close, save }: {
  id: string; item: TodoItem; draftId?: string; close: () => void; save: (value: string) => void;
}) {
  const t = useT();
  const project = useProjects(s => s.activeId);
  const key = nodeDraftKey('todo-detail', project, id, JSON.stringify([draftId, item.id]));
  const [text, setText] = useSessionDraft(key, item.detail ?? '');
  const host = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const boundary = useInlineEditDismiss({ active: true, ref: host, onOutside: close, onCancel: close, restoreFocus: false });
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  const finish = (apply: boolean) => {
    if (apply && text !== (item.detail ?? '')) save(text);
    useUiStore.getState().setDraft(key, '');
    close();
  };
  return <div ref={host} {...boundary} data-editor-frame="composer" data-todo-detail-editor className="todo-editor" data-cursor="neutral">
    <textarea data-editor="embedded" ref={input} aria-label={t('todo.editDetail')} placeholder={t('todo.detailPlaceholder')} rows={3}
      value={text} onChange={event => setText(event.currentTarget.value)}
      onKeyDown={event => {
        if (!isImeComposing(event) && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          finish(true);
        }
      }} />
    <div className="editor-actions todo-editor-actions">
      <button type="button" data-editor-action="cancel" onClick={() => finish(false)}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save" data-save-detail onClick={() => finish(true)}>{t('common.save')}</button>
    </div>
  </div>;
}
