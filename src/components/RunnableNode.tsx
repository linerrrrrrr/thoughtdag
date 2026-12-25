import { useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import { useT } from '../i18n';
import { nodeKindIcons } from '../lib/content-icons';
import { useNodeDetail } from '../lib/node-detail';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { runnableTaskKey, useRunnableTasks } from '../lib/runnable-node';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { isViewerMode } from '../lib/viewer';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtNode } from '../types';
import NodeConnectionHandles from './NodeConnectionHandles';
import NodeDetailsButton from './NodeDetailsButton';
import NodeChatButton from './NodeChatButton';
import SideChatMarks from './SideChatMarks';
import NodeOverview from './NodeOverview';
import NodeResizeControls from './NodeResizeControls';
import RunnableWorkspace from './RunnableWorkspace';
import './RunnableNode.css';

export default function RunnableNode({ id, data, selected, width, height, readOnly = false }: NodeProps<ThoughtNode> & { readOnly?: boolean }) {
  const t = useT();
  const kind = data.stepKind === 'cli' || data.stepKind === 'notebook-cell' ? data.stepKind : 'python';
  const label = t(`palette.${kind}`);
  const Icon = nodeKindIcons[kind];
  const editable = !readOnly && !isViewerMode;
  const project = useProjects(state => state.activeId);
  const [editing, setEditing] = useState(false);
  const task = useRunnableTasks(state => state.active.get(runnableTaskKey(project, id)));
  const { tier, fixed } = useNodeDetail(data.detailLevel);
  const overview = tier !== 'work' && !editing;
  const fitContentHeight = !overview && !editing && data.fitContentHeight === true;
  const selectedId = useStore(state => state.selectedNodeId);
  const active = selected || selectedId === id;
  const level = overview ? (tier === 'glyph' ? 'compact' : 'summary') : 'full';
  const summaryName = data.displayName || data.question.trim().split('\n', 1)[0] || label;
  const status = task?.status ?? data.runResult?.status;

  return <div className={`content-card runnable-node w-full h-full min-w-0 flex flex-col bg-card rounded-node border border-line ${active ? 'node-selected' : ''} ${data.archived ? 'opacity-35' : ''}`}
    data-type-surface="canvas-geometry" data-cursor="inherit" data-runnable-node={kind}
    data-node-overview-kind={overview ? kind : undefined} data-node-overview-surface={overview ? level : undefined}
    data-overview-sized={overview && data.overviewResizeHeight !== undefined || undefined}
    data-node-detail-level={level} data-node-detail-locked={data.detailLevel || undefined}
    data-fit-content-height={fitContentHeight || undefined}
    style={{ ...nodeShellMetrics(width, height), height: overview ? data.overviewResizeHeight : fitContentHeight ? 'auto' : height ?? 480 }}
    onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) useStore.getState().setSelectedNodeId(id); }}>
    <NodeConnectionHandles id={id} large={overview} />
    {!overview && !!data.sideChats?.length && <SideChatMarks nodeId={id} chats={data.sideChats} />}
    {overview ? <div data-cursor="inherit" className="drag-handle" onDoubleClick={event => {
      if (editable) { event.stopPropagation(); setEditing(true); }
    }}>
      <NodeOverview name={summaryName} preview={data.displaySummary ?? data.response} compact={tier === 'glyph'} previewAlways={!!fixed}
        action={!!data.sideChats?.length && <NodeChatButton nodeId={id} chats={data.sideChats} />}
        typeLabel={label} icon={<Icon size={16} strokeWidth={1.75} />} meta={status ? t(`runnable.${status}`) : undefined} />
    </div> : <div className="node-reading-frame">
      <div className="material-header runnable-header flex shrink-0 items-center gap-2 border-b py-section-gap drag-handle"
        data-type-surface="canvas-object" data-node-details-header>
        <Icon size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" />
        <span className="text-control font-medium text-ink shrink-0">{label}</span>
        <span className="truncate text-control text-ink-muted flex-1" data-node-name>{data.displayName}</span>
        {!!data.sideChats?.length && <NodeChatButton nodeId={id} chats={data.sideChats} />}
        <NodeDetailsButton nodeId={id} onToggle={() => setEditing(false)} />
        {editable && <button type="button" data-runnable-delete data-node-header-delete className="runnable-icon-button object-action-danger nodrag nopan" aria-label={t('actions.deleteNode')}
          onClick={event => { event.stopPropagation(); void confirmNodeDeletion({ nodeIds: [id] }); }}><Trash2 size={14} /></button>}
      </div>
      <div className="material-content runnable-content nodrag nowheel" data-type-surface="canvas-object">
        <RunnableWorkspace id={id} data={data} kind={kind} surface="node" editable={editable} editing={editing} onEditingChange={setEditing} />
      </div>
    </div>}
    {editable && <NodeResizeControls id={id} selected={active} overview={overview} />}
  </div>;
}
