import { useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown,
  Check, Minus, MoreHorizontal, PencilLine, Plus, Sparkles, Square } from 'lucide-react';
import type { Attachment } from '../types';
import { fmt, useT } from '../i18n';
import { generateId } from '../utils';
import { useProjects } from '../store/projects';
import { confirmDeletion } from '../lib/ui-store';
import { isViewerMode } from '../lib/viewer-mode';
import { timeLabel } from '../lib/video';
import { applyTodoDraft, draftState, earlierAnswers, editGroups, todoOperation, todoRevisions,
  type TodoDocument, type TodoGroup, type TodoItem, type TodoTarget } from '../lib/todo';
import type { TodoExecution } from '../lib/todo-send';
import { changeTodo, openTodoFile, TodoPresentation } from '../lib/todo-canvas';
import { useTodoReorder } from '../lib/use-todo-reorder';
import { TodoDetailEditor, TodoRowMenu, type TodoActions } from './TodoRowActions';
import { TodoBar, TodoIcon, TodoShortEdit } from './TodoParts';

interface Props {
  id: string;
  doc: TodoDocument;
  files: Attachment[];
  title?: string;
  execution: TodoExecution;
  target?: TodoTarget;
  instruct: (target: TodoTarget) => void;
}

export default function TodoList({ id, doc: source, files, title, execution, instruct, target }: Props) {
  const ids = files.map(file => file.id);
  const { model, loading, waiting } = execution;
  const generating = waiting?.mode === 'list';
  const state = draftState(source, ids);
  const operation = generating ? waiting.operation : todoOperation(target);
  const draft = !source.draft?.hidden ? source.draft : undefined;
  const doc = draft ? { ...source, groups: draft.groups } : source;
  const original = source.groups.flatMap(group => group.items);
  const originalIds = new Set(original.map(item => item.id));
  const hasList = original.length > 0;
  const hasContext = !!files.length || hasList || !!earlierAnswers(source, ids).length;
  const cutoff = draft?.throughId ? source.turns.findIndex(turn => turn.id === draft.throughId) + 1 : 0;
  const incomplete = files.some(file => !file.transcript?.length && !(file.editedText ?? file.extractedText)?.trim());
  const t = useT();
  const present = useContext(TodoPresentation);
  const [open, setOpen] = useState('');
  const [actions, setActions] = useState<TodoActions>();
  const menuId = useId();
  const [edit, setEdit] = useState('');
  const closed = doc.folded?.includes('list');
  const items = doc.groups.flatMap(group => group.items);
  const proposed = new Set(items.map(item => item.id));
  const removed = draft ? original.filter(item => !proposed.has(item.id)) : [];
  const added = draft ? items.filter(item => !originalIds.has(item.id)) : [];
  const revised = draft && hasList ? todoRevisions(source.groups, draft.groups) : [];
  const expanded = doc.groups.some(group => !group.folded);
  const scroll = useRef<HTMLDivElement>(null);
  const cancel = () => setEdit('');
  useLayoutEffect(() => {
    const host = scroll.current;
    if (!host) return;
    const field = host.querySelector(edit ? '.todo-inline, [data-todo-detail-editor]' : '[data-task-details]');
    if (field) field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [edit, open]);
  const mutate = (change: (groups: TodoGroup[]) => TodoGroup[], content: boolean) => {
    const update = (value: TodoDocument) => {
      if (draft) {
        if (!value.draft || value.draft.id !== draft.id || value.draft.hidden) return value;
        return { ...value, draft: { ...value.draft, groups: change(value.draft.groups) } };
      }
      if (value.draft && !value.draft.hidden) return value;
      const groups = change(value.groups);
      return content ? editGroups(value, groups) : { ...value, groups };
    };
    if (content) { changeTodo(id, update); cancel(); }
    else present(update);
  };
  const modify = (change: (groups: TodoGroup[]) => TodoGroup[]) => mutate(change, true);
  const fold = (change: (groups: TodoGroup[]) => TodoGroup[]) => mutate(change, false);
  const toggleDraft = () => present(value => value.draft ? {
    ...value, draft: { ...value.draft, hidden: !value.draft.hidden }, folded: value.folded?.filter(pane => pane !== 'list'),
  } : value);
  const accept = () => {
    if (!draft || state === 'stale' || !items.length) return;
    changeTodo(id, value => applyTodoDraft(value, draft.id, ids), title ? undefined : draft.title);
  };
  const updateGroup = (groupId: string, change: (group: TodoGroup) => TodoGroup) =>
    modify(groups => groups.map(group => group.id === groupId ? change(group) : group));
  const updateItem = (groupId: string, itemId: string, patch: Partial<TodoItem>) => updateGroup(groupId, group =>
    ({ ...group, items: group.items.map(item => item.id === itemId ? { ...item, ...patch } : item) }));
  const addItem = (title: string, target: string) => {
    const item = { id: generateId(), title, done: false };
    updateGroup(target, group => ({ ...group, folded: false, items: [...group.items, item] }));
  };
  const addIn = (group: TodoGroup) => {
    setEdit('add:' + group.id);
    if (group.folded) fold(groups => groups.map(g => g.id === group.id ? { ...g, folded: false } : g));
  };
  const addGroup = () => {
    if (closed) present(value => ({ ...value, folded: value.folded?.filter(pane => pane !== 'list') }));
    setEdit('group');
  };
  const remove = async (group: TodoGroup, item?: TodoItem) => {
    const project = useProjects.getState().activeId;
    if (!await confirmDeletion({ title: t(item ? 'todo.removeTask' : 'todo.removeGroup'),
      message: t('todo.deleteNote'), excerpt: (item ?? group).title }) || project !== useProjects.getState().activeId) return;
    if (item) updateGroup(group.id, g => ({ ...g, items: g.items.filter(row => row.id !== item.id) }));
    else modify(groups => groups.filter(g => g.id !== group.id));
  };
  const sort = useTodoReorder(scroll, doc.groups, !!closed || isViewerMode || !!edit,
    next => modify(groups => groups === doc.groups ? next : groups));
  const more = (group: TodoGroup, item?: TodoItem) => {
    const row = item ?? group;
    const visible = actions?.group === group && actions.item === item;
    return <TodoIcon label={fmt(t('todo.rowActions'), { title: row.title || t('todo.ungrouped') })}
      aria-haspopup="menu" aria-expanded={visible} aria-controls={visible ? menuId : undefined}
      data-group-actions={item ? undefined : group.id} data-item-actions={item?.id}
      onClick={event => setActions(visible ? undefined : {
        anchor: event.currentTarget, group, item, scrollTop: scroll.current?.scrollTop ?? 0,
      })}>
      <MoreHorizontal size={16} />
    </TodoIcon>;
  };
  const hint = t(loading ? 'todo.reading' : !model ? 'todo.missingModel' : !hasContext ? 'todo.needContext'
    : incomplete ? 'todo.dataMissing' : hasList || draft ? 'todo.generateFreshHint' : 'todo.instructionHint');
  const hintId = useId();
  const showInlineHint = !closed && !generating && !draft && !doc.groups.length && !edit && !isViewerMode && !operation;
  return <section className={'todo-list' + (closed ? ' is-closed' : '')} aria-label={t('todo.list')}
    data-list-draft={draft?.id} aria-busy={generating}>
    <TodoBar doc={doc} pane="list" count={draft ? t('todo.listDraft') : items.length ? items.filter(i => i.done).length + ' / ' + items.length : ''}>
      {!isViewerMode && generating &&
        <button type="button" className="todo-action todo-generate" data-stop-list onClick={() => waiting.controller.abort()}>
          <Square size={13} />{t(operation === 'modify' ? 'todo.stopModify' : 'todo.stopGenerate')}</button>}
      {!isViewerMode && !closed && !generating && source.draft && <div className="todo-review" data-action-group="tool">
        <button type="button" data-button="quiet" data-toggle-draft onClick={toggleDraft}>
          {t(!draft ? 'todo.showDraft' : hasList ? 'todo.viewCurrent' : 'todo.later')}
        </button>
        {draft && <button type="button" data-button="primary" data-apply-todo disabled={state === 'stale' || !items.length || !!waiting}
          onClick={accept}>{t(hasList ? 'todo.applyUpdate' : 'todo.accept')}</button>}
      </div>}
      {!closed && doc.groups.length > 0 &&
        <TodoIcon label={t(expanded ? 'todo.foldAll' : 'todo.unfoldAll')} onClick={() => fold(groups =>
          groups.map(g => ({ ...g, folded: expanded })))}>
          {expanded ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
        </TodoIcon>}
      {!isViewerMode && <TodoIcon label={t('todo.newGroup')} data-add-group onClick={addGroup}>
        <Plus size={16} />
      </TodoIcon>}
    </TodoBar>
    {!closed && <>
      <div className="todo-scroll todo-groups" ref={scroll} {...sort.events} data-cursor={sort.events['data-magnetic-dragging'] ? 'dragging' : 'neutral'}
        onScroll={event => {
          if (actions && event.currentTarget.scrollTop !== actions.scrollTop) setActions(undefined);
        }}>
        {generating && <p role="status" className="todo-list-note">{t(operation === 'modify' ? 'todo.modifying' : 'todo.generating')}</p>}
        {showInlineHint && <p id={hintId} className="todo-list-note">{hint}</p>}
        {draft && !generating && state === 'stale' && <p className="todo-list-note" data-stale-proposal role="status">{t('todo.expired')}</p>}
        {draft && !generating && state === 'ready' && cutoff > 0 && <p className="todo-list-note" data-draft-cutoff={cutoff}>
          {fmt(t('todo.cutoffNote'), { n: cutoff })}</p>}
        {draft && !generating && state === 'continued' && <p className="todo-list-note">{t('todo.newDiscussion')}</p>}
        {draft && hasList && (added.length > 0 || removed.length > 0 || revised.length > 0) &&
          <details className="todo-changes" open={!!removed.length || !!revised.length}>
          <summary>{[added.length && fmt(t('todo.diffAdd'), { n: added.length }),
            revised.length && fmt(t('todo.diffEdit'), { n: revised.length }),
            removed.length && fmt(t('todo.diffRemove'), { n: removed.length })].filter(Boolean).join(' · ')}</summary>
          {revised.map(change => <div className="todo-revision" data-revised-item key={change.id}>
            {change.from !== change.to ? <><del>{change.from}</del> → <strong>{change.to}</strong></> : change.to || t('todo.ungrouped')}
            {change.positions ? <> · {fmt(t('todo.groupMoved'), change.positions)}</>
              : change.moved ? <> · {t('todo.reordered')}</>
                : change.detail && change.from === change.to ? <> · {t('todo.detailChanged')}</> : null}
          </div>)}
          {removed.map(item => <div className="todo-row" data-removed-item key={item.id}>
            <Minus size={14} aria-label={t('todo.willRemove')} /><del>{item.title}</del>
          </div>)}
          {added.map(item => <div className="todo-row" data-added-item key={item.id}>
            <Plus size={14} aria-label={t('todo.willAdd')} />{item.title}
          </div>)}
        </details>}
        <div className="todo-sections" {...sort.sectionProps}
          data-cursor={sort.sectionProps['data-magnetic-dragging'] ? 'dragging' : 'neutral'}>
          {sort.display.map(group => <div key={group.id} data-group={group.id} className="todo-group-slot"
            {...sort.groupSlot(group.id)} data-cursor="neutral">
            <div className="todo-group" ref={element => sort.groupCard(group.id, element)}>
              <div className="todo-row todo-group-head" data-todo-group-heading={group.id}>
                {edit === group.id
                  ? <TodoShortEdit label={t('todo.editGroup')} initial={group.title} onCancel={cancel}
                      onSave={title => updateGroup(group.id, g => ({ ...g, title }))} />
                  : <><button type="button" className="todo-collapse" aria-expanded={!sort.folded(group)}
                    {...sort.handle({ kind: 'group', id: group.id })} aria-description={isViewerMode ? undefined : t('todo.moveHint')}
                    onClick={() => fold(groups => groups.map(g =>
                      g.id === group.id ? { ...g, folded: !g.folded } : g))}>
                    {sort.folded(group) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                    <span data-sort-label>{group.title || t('todo.ungrouped')}</span>
                  </button>
                  {!isViewerMode && <TodoIcon label={t('todo.newTask')} data-add-task={group.id} onClick={() => addIn(group)}>
                    <Plus size={16} />
                  </TodoIcon>}
                  {!isViewerMode && more(group)}</>}
              </div>
              {!sort.folded(group) && sort.items(group).map(item => <div key={item.id} data-item={item.id}
                className="todo-item" {...sort.itemSlot(item.id)} data-cursor="neutral">
                <div ref={element => sort.itemCard(item.id, element)}>
                  <div className="todo-row todo-task">
                    {draft ? <span className="todo-draft-marker" aria-hidden>{item.done ? <Check size={16} /> : '·'}</span> :
                      <input type="checkbox" data-tick={item.id} checked={item.done} disabled={isViewerMode}
                        aria-label={t(item.done ? 'todo.undone' : 'todo.done') + ' · ' + item.title}
                        onChange={event => updateItem(group.id, item.id, { done: event.target.checked })} />}
                    {edit === item.id ? <TodoShortEdit initial={item.title} label={t('todo.editTask')}
                      onSave={title => updateItem(group.id, item.id, { title })} onCancel={cancel} /> :
                      <button type="button" className="todo-open" data-detail={item.id} aria-expanded={open === item.id}
                        {...sort.handle({ kind: 'item', id: item.id })} aria-description={isViewerMode ? undefined : t('todo.moveHint')}
                        onClick={() => setOpen(open === item.id ? '' : item.id)}>
                        <span data-sort-label>{item.title}</span>
                        {item.caption && <span className="text-control text-ink-muted">{item.caption}</span>}
                        {open === item.id ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>}
                    {!isViewerMode && edit !== item.id && more(group, item)}
                  </div>
                  {open === item.id && <div className="todo-details" data-task-details>
                    {edit === 'detail:' + item.id
                      ? <TodoDetailEditor key={item.id} id={id} item={item} draftId={draft?.id} close={cancel}
                          save={detail => updateItem(group.id, item.id, { detail })} />
                      : item.detail && <p>{item.detail}</p>}
                    {item.refs?.map((ref, i) => {
                      const file = files.find(f => f.id === ref.fileId);
                      const point = ref.page ? fmt(t('todo.page'), { n: ref.page }) : ref.seconds != null ? timeLabel(ref.seconds) : '';
                      return file ? <button type="button" key={i} className="todo-action" data-open-ref={ref.fileId} data-ref-page={ref.page}
                        onClick={() => openTodoFile(id, ref)}>{[ref.label || file.name, point].filter(Boolean).join(' · ')}</button>
                        : <span key={i} className="text-control text-ink-muted">{t('todo.unavailable')}</span>;
                    })}
                  </div>}
                </div>
              </div>)}
              {edit === 'add:' + group.id && <TodoShortEdit initial="" label={t('todo.item')}
                onSave={title => addItem(title, group.id)} onCancel={cancel} />}
            </div>
          </div>)}
        </div>
        {edit === 'group' && <TodoShortEdit initial="" label={t('todo.group')} onCancel={cancel}
          onSave={title => modify(groups => [...groups, { id: generateId(), title, items: [] }])} />}
      </div>
      {!isViewerMode && actions && doc.groups.includes(actions.group) &&
        <TodoRowMenu key={(actions.item ?? actions.group).id} id={menuId} actions={actions}
          close={() => setActions(undefined)} rename={() => setEdit((actions.item ?? actions.group).id)}
          edit={() => {
            if (!actions.item) return;
            setOpen(actions.item.id);
            setEdit('detail:' + actions.item.id);
          }} remove={() => void remove(actions.group, actions.item)} />}
      {!isViewerMode && <div className="todo-foot todo-row">
        <button type="button" className="todo-action" data-instruct-list data-generate-list
          aria-pressed={operation === 'generate'} disabled={!!waiting} data-tooltip={hint}
          aria-describedby={showInlineHint ? hintId : undefined} onClick={() => instruct({ kind: 'list', operation: 'generate' })}>
          <Sparkles size={16} aria-hidden />{t('todo.aiGenerate')}
        </button>
        <button type="button" className="todo-action" data-modify-list
          aria-pressed={operation === 'modify'} disabled={!!waiting}
          data-tooltip={t(hasList || (draft && state !== 'stale') ? 'todo.reviseHint' : 'todo.emptyRevision')}
          onClick={() => instruct({ kind: 'list', operation: 'modify' })}>
          <PencilLine size={16} aria-hidden />{t('todo.aiModify')}
        </button>
      </div>}
    </>}
  </section>;
}
