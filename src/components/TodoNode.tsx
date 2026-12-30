import { useContext, useEffect, useRef, useState, type DragEvent, type SyntheticEvent } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Columns2, Pencil, Rows2, Square } from 'lucide-react';
import { useStore } from '../store';
import { fmt, useT } from '../i18n';
import type { ThoughtNode } from '../types';
import { emptyTodo, type TodoDocument, type TodoTarget } from '../lib/todo';
import { changeTodo, importTodoFiles, setTodoLayout, TodoPresentation } from '../lib/todo-canvas';
import { useTodoExecution } from '../lib/todo-send';
import { isTextEditingTarget } from '../lib/canvas-shortcuts';
import { useNodeShellSize } from '../lib/use-node-shell-size';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import { useNodeDetail } from '../lib/node-detail';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { dockDimensionStyles } from '../lib/canvas-dimensions';
import { CanvasConnectionLayout } from '../lib/edge-routing-context';
import { nodeKindIcons } from '../lib/content-icons';
import { isConversationStart } from '../lib/graph';
import { isViewerMode } from '../lib/viewer-mode';
import { NodeHeaderActions, NodeHeaderFold } from './NodeHeaderControls';
import NodeConnectionHandles from './NodeConnectionHandles';
import { SideChatSlot } from './side-chat/SideChatSlot';
import NodeResizeControls from './NodeResizeControls';
import NodeContextSources from './NodeContextSources';
import NodeDetailsButton from './NodeDetailsButton';
import NodeInputRegion from './NodeInputRegion';
import NodeOverview from './NodeOverview';
import { TodoIcon, TodoShortEdit } from './TodoParts';
import { TodoFiles } from './TodoFiles';
import TodoList from './TodoList';
import TodoDialogue from './TodoDialogue';
import './TodoNode.css';

function keepControlLocal(event: SyntheticEvent) {
  if (event.target instanceof Element && event.target.closest('button, label, input, textarea, select, summary, a, [role="button"], [data-todo-settings-body], [data-chat-log]')) {
    event.stopPropagation();
  }
}

export function TodoBody({ id, data, panel = false }: Pick<ThoughtNode, 'id' | 'data'> & { panel?: boolean }) {
  const [target, setTarget] = useState<TodoTarget>();
  const [preview, setPreview] = useState<TodoDocument>();
  const doc = preview ?? data.todo ?? emptyTodo();
  const execution = useTodoExecution(id, doc.model);
  const stacked = panel || !!doc.stacked;
  const focusConversation = (command: TodoTarget) => {
    setTarget(command);
    if (doc.folded?.includes('talk')) changeTodo(id, d => ({ ...d, folded: d.folded?.filter(k => k !== 'talk') }));
  };
  return <div className="todo-body nodrag nopan nowheel" data-layout={stacked ? 'stack' : 'split'}
    data-todo-panel={panel || undefined} onDoubleClick={event => event.stopPropagation()}
    onPointerDown={keepControlLocal} onMouseDown={keepControlLocal} onClick={keepControlLocal}
    onKeyDown={event => { if (event.key !== 'Escape' && isTextEditingTarget(event.target)) event.stopPropagation(); }}>
    <TodoPresentation value={update => {
      if (isViewerMode) setPreview(previous => update(previous ?? doc));
      else changeTodo(id, update);
    }}>
      <TodoFiles id={id} data={data} doc={doc} />
      <div className="todo-panes">
        <TodoDialogue id={id} data={data} doc={doc} execution={execution} target={target}
          exitMode={() => setTarget(undefined)} />
        <TodoList id={id} doc={doc} files={data.attachments} execution={execution} title={data.displayName} target={target}
          key={doc.draft && !doc.draft.hidden ? doc.draft.id : 'current'}
          instruct={focusConversation} />
      </div>
    </TodoPresentation>
  </div>;
}

/** The overview uses only the checkmarks in the saved list. */
function TodoOverview({ doc }: { doc: TodoDocument }) {
  const t = useT();
  const tasks = doc.groups.flatMap(group => group.items);
  const remaining = tasks.filter(item => !item.done);
  return <div className="node-overview todo-overview drag-handle" data-node-details-header
    data-type-surface="overview" data-node-overview data-todo-overview="items">
    <div className="node-summary-heading todo-overview-head">
      <span>{t(!remaining.length ? 'todo.list' : 'todo.remaining')}</span>
      {!!tasks.length && <span className="tabular-nums">{fmt(t('todo.completed'), { done: tasks.length - remaining.length, total: tasks.length })}</span>}
    </div>
    <div className="node-summary-body">
      {remaining.slice(0, 3).map(row => <div key={row.id} className="todo-overview-row" data-overview-task>
        <Square size={14} aria-hidden />
        <span className="truncate" data-tooltip={row.title} data-tooltip-overflow>{row.title}</span>
      </div>)}
      {remaining.length > 3 && <div className="text-meta text-ink-muted">{fmt(t('todo.additional'), { n: remaining.length - 3 })}</div>}
      {!remaining.length && <p className="text-control text-ink-muted">{t(tasks.length ? 'todo.finished' : 'todo.emptyList')}</p>}
    </div>
  </div>;
}

export default function TodoNode({ id, data, width, height, selected }: NodeProps<ThoughtNode>) {
  const t = useT();
  const node = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [working, setWorking] = useState(false);
  const [drop, setDrop] = useState(false);
  const shell = useNodeShellSize(id);
  const layout = useContext(CanvasConnectionLayout);
  const active = useStore(s => s.selectedNodeId === id) || selected;
  const start = useStore(s => isConversationStart(id, s.edges));
  const { tier, fixed } = useNodeDetail(data.detailLevel);
  const full = fixed === 'full';
  const reduced = tier !== 'work' || (!full && data.isCollapsed);
  const overview = !working && !renaming && reduced;
  const sideChat = !isViewerMode && !reduced && !data.archived;
  const glyph = overview && tier === 'glyph';
  const toggle = () => useStore.getState().toggleCollapse(id, { tier, collapsed: reduced && !overview ? true : undefined });
  const fixedHeight = overview ? data.overviewResizeHeight : shell.height;
  const refresh = useBatchedNodeInternals();
  useEffect(() => { refresh(id); }, [id, refresh, layout, overview, glyph, shell.width, fixedHeight, data.todo?.stacked]);
  const title = data.displayName || t('todo.untitled');
  const stacked = data.todo?.stacked;
  const compactName = data.displayName || data.todo?.groups.find(g => g.title)?.title || data.attachments[0]?.name || t('todo.name');
  const onFile = (event: DragEvent, read: boolean) => {
    if (isViewerMode || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDrop(!read);
    if (read) importTodoFiles(id, event.dataTransfer.files);
  };
  return <div ref={node} data-todo-node={id} data-type-surface="canvas-geometry" data-cursor="inherit"
    data-node-detail-level={overview ? glyph ? 'compact' : 'summary' : 'full'}
    data-side-chat-available={sideChat || undefined}
    data-node-overview-surface={overview ? glyph ? 'compact' : 'summary' : undefined}
    data-node-overview-kind={overview ? start ? 'start' : 'thought' : undefined}
    data-node-detail-locked={data.detailLevel || undefined}
    data-overview-sized={overview && data.overviewResizeHeight !== undefined || undefined}
    data-connection-layout={layout} data-thought-natural-height={overview || undefined}
    data-thought-resized={fixedHeight != null || undefined}
    data-fit-content-height={!overview && fixedHeight == null && data.fitContentHeight || undefined}
    style={{ ...nodeShellMetrics(width, height), ...(layout === 'dock' && dockDimensionStyles),
      width: shell.width ?? width, height: fixedHeight }}
    className={(glyph ? (active ? 'glyph-selected' : '') : 'thought-node conversation-node relative flex flex-col rounded-node ' +
      (start ? 'root-node' : 'conversation-step-node') + (overview ? ' map-node' : '') +
      (active ? ' node-selected' : '') + (drop ? ' node-drop-target' : '')) + (data.archived ? ' opacity-35 saturate-50' : '')}
    onFocusCapture={event => setWorking(event.target.matches('textarea,input,select,[contenteditable="true"]'))}
    onBlurCapture={event => { if (!(event.relatedTarget instanceof Node) || !node.current?.contains(event.relatedTarget)) setWorking(false); }}
    onDragOver={event => onFile(event, false)} onDragLeave={() => setDrop(false)} onDrop={event => onFile(event, true)}>
    {!isViewerMode && <NodeResizeControls id={id} selected={active} overview={overview} />}
    {active && <div className="node-border-labels" data-type-surface="node-badge">
      <NodeContextSources nodeId={id} nodeNumber={glyph ? undefined : data.nodeNumber} />
    </div>}
    <NodeConnectionHandles id={id} large={overview} />
    {sideChat && <SideChatSlot id={id} />}
    {layout && <NodeInputRegion nodeId={id} compact={overview} />}
    {glyph ? <div className="drag-handle w-full" data-glyph-node data-node-details-header>
      <NodeOverview compact name={compactName} source={compactName} variant={start ? 'start' : 'thought'}
        icon={<nodeKindIcons.todo />} action={<NodeDetailsButton nodeId={id} />} />
    </div> : <div className="conversation-node-content" data-type-surface="conversation">
      <div data-node-details-header data-type-surface="overview" className="thought-node-header shrink-0 border-b border-line drag-handle">
        <div className="node-header-main">
          <NodeHeaderFold key={!overview && reduced ? 'temporary' : 'body'} collapsed={overview} accent={start || data.isCollapsed} toggle={toggle}
            label={t(overview ? 'todo.expandNode' : 'todo.foldNode')} />
          <div className="node-header-author todo-author" onPointerDown={keepControlLocal} onMouseDown={keepControlLocal} onClick={keepControlLocal}>
            <span data-plan-kind className="text-control shrink-0 font-semibold text-ink" lang="en">{t('todo.name')}</span>
            <span className="text-meta text-ink-muted" aria-hidden="true">·</span>
            {renaming ? <TodoShortEdit label={t('todo.rename')} initial={data.displayName || ''} allowEmpty
              onSave={value => { changeTodo(id, doc => doc, value); setRenaming(false); }}
              onCancel={() => setRenaming(false)} /> :
              <span className="text-meta font-medium text-ink truncate" data-plan-title data-tooltip={title} data-tooltip-overflow data-cursor="inherit"
                onDoubleClick={event => { event.stopPropagation(); if (!isViewerMode) setRenaming(true); }}>{title}</span>}
          </div>
          <NodeHeaderActions id={id} card={node} collapsed={overview} toggleBody={toggle} before={!isViewerMode && !renaming &&
            <div className="todo-header-tools" onPointerDown={keepControlLocal} onMouseDown={keepControlLocal} onClick={keepControlLocal}>
              <TodoIcon data-rename-plan label={t('todo.rename')} onClick={() => setRenaming(true)}><Pencil size={15} /></TodoIcon>
              {!overview && <TodoIcon label={t(stacked ? 'todo.split' : 'todo.stack')} data-reflow
                onClick={() => setTodoLayout([id], !stacked)}>
                {stacked ? <Columns2 size={16} /> : <Rows2 size={16} />}
              </TodoIcon>}
            </div>} />
        </div>
      </div>
      {overview ? <TodoOverview doc={data.todo ?? emptyTodo()} /> : <TodoBody id={id} data={data} />}
    </div>}
  </div>;
}
