import { useEffect, useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Loader2, Pencil, Play, Square } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { nodeKindIcons } from '../lib/content-icons';
import { useNodeDetail } from '../lib/node-detail';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { useAgentSourceEdit } from '../lib/agents/source-edits';
import { checkLocalRunner, runRunnableNode, saveRunnableSource, useRunnableTasks } from '../lib/runnable-node';
import { toast, useUiStore } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { isViewerMode } from '../lib/viewer';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtNode } from '../types';
import NodeConnectionHandles from './NodeConnectionHandles';
import NodeOverview from './NodeOverview';
import NodeResizeControls from './NodeResizeControls';
import './RunnableNode.css';

const isGeometryControl = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('.react-flow__resize-control, .react-flow__controls');

export default function RunnableNode({ id, data, selected, width, height, readOnly = false }: NodeProps<ThoughtNode> & { readOnly?: boolean }) {
  const t = useT();
  const kind = data.stepKind === 'cli' || data.stepKind === 'notebook-cell' ? data.stepKind : 'python';
  const label = t(`palette.${kind}`);
  const Icon = nodeKindIcons[kind];
  const editable = !readOnly && !isViewerMode;
  const project = useProjects(state => state.activeId);
  const sourceEdit = useAgentSourceEdit(project, id, data.question);
  const draftKey = `runnable:${project}:${id}`;
  const draft = useUiStore(state => state.drafts[draftKey]);
  const [editing, setEditing] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const task = useRunnableTasks(state => state.active.get(id));
  const { tier, fixed } = useNodeDetail(data.detailLevel);
  const overview = tier !== 'work' && !editing;
  const selectedId = useStore(state => state.selectedNodeId);
  const active = selected || selectedId === id;
  const source = editing ? draft ?? data.question : data.question;
  const result = data.runResult;
  const status = result && (result.status === 'error' && result.exitCode !== null
    ? fmt(t('runnable.exitCode'), { code: result.exitCode })
    : t(`runnable.${result.status}`));
  const local = useRunnableTasks(state => state.available);
  useEffect(() => { if (editable) checkLocalRunner(); }, [editable]);
  const close = () => {
    useUiStore.getState().setDraft(draftKey, '');
    setEditing(false);
  };
  const edit = useInlineEditDismiss({
    active: editing, ref: editor, onOutside: () => setEditing(false), onCancel: close, restoreFocusRef: editButton,
    ignoreOutside: event => isGeometryControl(event.target), ignoreFocusOutside: isGeometryControl,
  });
  const save = () => {
    if (editable && saveRunnableSource(id, kind, source)) close();
  };
  const run = () => {
    if (editable && runRunnableNode(id, kind, source) && editing) close();
  };
  const level = overview ? (tier === 'glyph' ? 'compact' : 'summary') : 'full';
  const summaryName = data.displayName || data.question.trim().split('\n', 1)[0] || label;

  return (
    <div className={`content-card runnable-node w-full h-full min-w-0 flex flex-col bg-card rounded-node border border-line ${active ? 'node-selected' : ''} ${data.archived ? 'opacity-35' : ''}`}
      data-type-surface="canvas-geometry" data-cursor="inherit" data-runnable-node={kind}
      data-node-overview-kind={overview ? kind : undefined} data-node-overview-surface={overview ? level : undefined}
      data-overview-sized={overview && data.overviewResizeHeight !== undefined || undefined}
      data-node-detail-level={level} data-node-detail-locked={data.detailLevel || undefined}
      style={{ ...nodeShellMetrics(width, height), height: overview ? data.overviewResizeHeight : undefined }}
      onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) useStore.getState().setSelectedNodeId(id); }}>
      <NodeConnectionHandles id={id} large={overview} />
      {overview ? (
        <div data-cursor="inherit" className="drag-handle" onDoubleClick={event => {
          if (editable && !task) { event.stopPropagation(); setEditing(true); }
        }}>
          <NodeOverview name={summaryName} preview={data.displaySummary ?? data.response} compact={tier === 'glyph'} previewAlways={!!fixed}
            typeLabel={label} icon={<Icon size={16} strokeWidth={1.75} />} meta={task ? t('runnable.running') : sourceEdit ? t('runnable.agentChanges') : status} />
        </div>
      ) : <div className="node-reading-frame">
        <div className="material-header runnable-header flex shrink-0 items-center gap-2 border-b py-section-gap drag-handle" data-type-surface="canvas-object">
          <Icon size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" />
          <span className="text-control font-medium text-ink">{label}</span>
          {data.displayName && <span className="truncate text-control text-ink-muted" data-node-name>{data.displayName}</span>}
        </div>
        <div className="material-content runnable-content nodrag nowheel" data-type-surface="canvas-object">
          <div ref={editor} onBlur={edit.onBlur}>
            {sourceEdit && editable && !editing && <details open className="runnable-source-diff" data-runnable-diff data-export-omit="edit">
              <summary className="text-control text-ink-muted">{t('runnable.agentChanges')}</summary>
              <pre tabIndex={0} className="runnable-code text-body nopan" aria-label={t('runnable.agentChanges')}>
                {sourceEdit.lines.map((line, index) => <span key={index}
                  className={line.startsWith('+') ? 'activity-diff-add' : line.startsWith('-') ? 'activity-diff-remove' : 'text-ink-muted'}>
                  {line}{'\n'}
                </span>)}
              </pre>
            </details>}
            <pre className="runnable-source-view runnable-code text-body" data-cursor="text"
              aria-label={t(kind === 'cli' ? 'runnable.command' : 'runnable.code')}>
              {data.question || <span className="text-ink-faint">{t(kind === 'cli' ? 'runnable.emptyCommand' : 'runnable.emptyCode')}</span>}
            </pre>
            {editing && <textarea data-editor="body" data-editor-border="line" className="runnable-code nopan w-full" aria-label={t(kind === 'cli' ? 'runnable.command' : 'runnable.code')}
              data-runnable-source data-export-omit="edit" value={source} rows={Math.min(12, Math.max(3, source.split('\n').length))}
              spellCheck={false} autoFocus autoCapitalize="off" autoComplete="off"
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); save(); }
              }}
              onChange={event => useUiStore.getState().setDraft(draftKey, event.target.value, true)} />}
            {editable && <>
              <div className="runnable-actions flex flex-wrap items-center gap-2" data-export-omit="edit">
                {editing ? <>
                  <button type="button" data-editor-action="cancel" onClick={close}>{t('common.cancel')}</button>
                  <button type="button" data-editor-action="save" data-runnable-save onClick={save}>{t('common.save')}</button>
                </> : <button type="button" ref={editButton} data-runnable-edit disabled={!!task}
                  onClick={() => setEditing(true)} className="runnable-button">
                  <Pencil size={14} />{t(draft !== undefined ? 'edit.resumeDraft' : 'runnable.edit')}
                </button>}
                {task ? <button type="button" className="runnable-button runnable-primary ms-auto" onClick={() => {
                  task.abort();
                  toast('info', t('runnable.stopped'));
                }}>
                  <Square size={13} />{t('runnable.stop')}
                </button> : <button type="button" className="runnable-button runnable-primary ms-auto" data-runnable-run
                  disabled={!source.trim() || !local || !project} onClick={run}>
                  <Play size={14} />{t(editing ? 'runnable.saveRun' : 'runnable.run')}
                </button>}
              </div>
              <p className="runnable-hint text-control text-ink-muted" data-export-omit="edit">
                {t(local === false ? 'runnable.localOnly' : kind === 'notebook-cell' ? 'runnable.cellHint' : kind === 'cli' ? 'runnable.cliHint' : 'runnable.workspaceHint')}
              </p>
            </>}
          </div>
          {(result || task || data.response) && <section className="runnable-output">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-control font-medium">{t(task && result ? 'runnable.previousOutput' : 'runnable.output')}</span>
              <span className={`text-meta ${!task && result && result.status !== 'success' ? 'text-danger' : 'text-ink-muted'}`}
                role="status" data-runnable-status={task ? 'running' : result?.status}>
                {task ? <><Loader2 size={13} className="inline animate-spin me-1" />{t('runnable.running')}</> : status}
              </span>
            </div>
            {result && result.source !== data.question && <p className="text-control text-warm">{t('runnable.stale')}</p>}
            {data.response ? <pre tabIndex={0} className="runnable-stdout text-body nopan" data-runnable-output>{data.response}</pre>
              : result && <p className="text-control text-ink-faint" data-runnable-output>{t('runnable.emptyOutput')}</p>}
          </section>}
        </div>
      </div>}
      {editable && <NodeResizeControls id={id} selected={active} overview={overview} />}
    </div>
  );
}
