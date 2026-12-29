import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { History, Loader2, Pencil, Play, Settings2, Square } from 'lucide-react';
import DOMPurify from 'dompurify';
import { fmt, useDateLocale, useT } from '../i18n';
import type { RunnableKind, RunOutput, ThoughtData } from '../types';
import { useProjects } from '../store/projects';
import { confirmDialog, toast, useUiStore } from '../lib/ui-store';
import { useAgentSourceEdit } from '../lib/agents/source-edits';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import {
  checkLocalRunner, dismissRunnableObservation, interruptRunnableNode, recoverRunnableCanvas, runRunnableNode,
  runnableSourceRatio, runnableTaskKey, saveRunnableSource, setRunnableSourceRatio, useRunnableTasks,
} from '../lib/runnable-node';
import { runnableOutputPreview } from '../lib/runnable-output';
import RunnableCodeEditor from './RunnableCodeEditor';
import { AttachmentImage } from './AttachmentMenu';
import RunnableEnvironmentPanel from './RunnableEnvironmentPanel';
import './RunnableNode.css';

const editorControl = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('[data-runnable-divider], [data-runnable-environment], [data-runnable-repair], .react-flow__resize-control, .react-flow__controls, [data-panel-resize]');
/** Only inert, bounded representations of a kernel's MIME bundle enter the page. */
export function RunnableOutput({ output, fallback }: { output?: RunOutput[]; fallback: string }) {
  const t = useT();
  const preview = runnableOutputPreview(output, fallback);
  return <>{preview.items.map((item, index) => {
    if (item.kind === 'image') return <AttachmentImage key={index} className="runnable-output-image" src={`data:${item.mime};base64,${item.data}`} alt={t('runnable.figure')} />;
    if (item.kind === 'html') {
      const html = DOMPurify.sanitize(item.html, {
        ALLOWED_TAGS: ['table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'div', 'span', 'p', 'pre', 'code', 'br', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li'],
        ALLOWED_ATTR: ['colspan', 'rowspan'],
      });
      return <div key={index} className="runnable-output-html text-body" dangerouslySetInnerHTML={{ __html: html }} />;
    }
    return <pre key={index} className={`runnable-stdout text-body ${item.kind === 'error' ? 'text-danger' : ''}`}>
      {item.kind === 'unsupported' ? t('runnable.unsupportedOutput') : item.text || t('runnable.emptyOutput')}
    </pre>;
  })}{preview.truncated && <p className="text-meta text-warning">{t('runnable.outputPreviewTruncated')}</p>}</>;
}

/** The same document, draft, geometry and execution record back both surfaces. */
export default function RunnableWorkspace({ id, data, kind, surface, editable, editing, onEditingChange }: {
  id: string; data: ThoughtData; kind: RunnableKind; surface: 'node' | 'panel'; editable: boolean;
  editing: boolean; onEditingChange: (editing: boolean) => void;
}) {
  const t = useT();
  const dateLocale = useDateLocale();
  const domId = useId();
  const project = useProjects(state => state.activeId);
  const task = useRunnableTasks(state => state.active.get(runnableTaskKey(project, id)));
  const local = useRunnableTasks(state => state.available);
  const draftKey = `runnable:${project}:${id}`;
  const draft = useUiStore(state => state.drafts[draftKey]);
  const sourceEdit = useAgentSourceEdit(project, id, data.question);
  const source = editing ? draft ?? data.question : data.question;
  const editorRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startY: number; startRatio: number; ratio: number } | null>(null);
  const [previewRatio, setPreviewRatio] = useState<number | null>(null);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [historyRun, setHistoryRun] = useState('latest');
  const [interrupting, setInterrupting] = useState(false);
  const environment = data.runnableEnvironment;
  const disconnected = useRunnableTasks(state => environment?.type === 'jupyter' && state.disconnected.has(environment.connectionId));
  const ratio = previewRatio ?? runnableSourceRatio(data.runnableSourceRatio);
  const fitted = surface === 'node' && !editing && data.fitContentHeight;
  const result = historyRun === 'latest' ? data.runResult : data.runHistory?.find(record => (record.runId ?? record.ranAt) === historyRun);
  if (historyRun !== 'latest' && !result) setHistoryRun('latest');
  const live = historyRun === 'latest' ? task : undefined;
  const shown = live ?? result;
  const status = shown?.status;
  const preparing = task?.status === 'queued' ? task.notebookPhase : undefined;
  const phase = live && preparing;
  const output = live?.output ?? result?.output ?? (historyRun === 'latest' ? data.response : '') ?? '';
  const stale = !!shown && shown.source !== source;
  const oldEnvironment = shown?.environment;
  const environmentChanged = !!oldEnvironment && (oldEnvironment.type !== (environment?.type ?? 'local')
    || environment?.type === 'jupyter' && oldEnvironment.type === 'jupyter' && (oldEnvironment.kernelId !== environment.kernelId || oldEnvironment.connectionId !== environment.connectionId)
    || environment?.type === 'local' && oldEnvironment.type === 'local' && !!environment.pythonPath && oldEnvironment.pythonPath !== environment.pythonPath);
  const remote = environment?.type === 'jupyter';
  const environmentLabel = remote ? (environment.kernelName || 'Python') + ' · ' + environment.kernelId.slice(0, 8)
    : t(kind === 'notebook-cell' ? 'runnable.managedNotebook' : 'runnable.localEnvironment');
  const cancelEdit = () => { useUiStore.getState().setDraft(draftKey, ''); onEditingChange(false); };
  const edit = useInlineEditDismiss({
    active: editing && !environmentOpen, ref: editorRef, actionsRef, onOutside: () => onEditingChange(false), onCancel: cancelEdit,
    restoreFocusRef: editButton, independentOutside: surface === 'node',
    ignoreOutside: event => editorControl(event.target), ignoreFocusOutside: editorControl,
  });
  useEffect(() => {
    if (!editable || !project) return;
    void checkLocalRunner().then(() => {
      if (useRunnableTasks.getState().available) return recoverRunnableCanvas(project);
    });
  }, [editable, project]);
  const cancelDrag = () => {
    const pointer = drag.current?.pointerId;
    drag.current = null; setPreviewRatio(null);
    if (pointer !== undefined && dividerRef.current?.hasPointerCapture(pointer)) dividerRef.current.releasePointerCapture(pointer);
  };
  useDismissableLayer({ open: previewRatio !== null, refs: [dividerRef], priority: 10,
    dismissOnOutside: false, restoreFocus: false, onDismiss: cancelDrag });
  const moveDivider = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    const available = (panesRef.current?.getBoundingClientRect().height ?? 0) - event.currentTarget.getBoundingClientRect().height;
    if (available <= 0) return;
    drag.current.ratio = runnableSourceRatio(drag.current.startRatio + (event.clientY - drag.current.startY) / available);
    setPreviewRatio(drag.current.ratio);
  };
  const endDivider = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const next = drag.current.ratio;
    cancelDrag();
    if (commit) setRunnableSourceRatio(id, next);
  };
  const save = () => { if (editable && saveRunnableSource(id, kind, source)) cancelEdit(); };
  const run = () => {
    if (disconnected) { setEnvironmentOpen(true); return; }
    if (editable && runRunnableNode(id, kind, source)) { setHistoryRun('latest'); if (editing) cancelEdit(); }
  };
  const stop = async () => {
    if (!project || interrupting) return;
    setInterrupting(true);
    try { await interruptRunnableNode(project, id); }
    catch (error) { toast('error', error instanceof Error ? error.message : t('runnable.failedRequest')); }
    finally { setInterrupting(false); }
  };

  return <div className="runnable-workspace" data-runnable-workspace={surface}>
    <div data-type-surface="material-control" data-node-control className="runnable-workspace-toolbar" data-export-omit="edit" inert={environmentOpen}>
      <button type="button" data-button="quiet" className="runnable-environment-button" data-runnable-environment
        data-tooltip={environmentLabel} data-tooltip-overflow
        disabled={!editable || !local || !!task && task.status !== 'unknown' || kind === 'cli'} aria-expanded={environmentOpen}
        onClick={() => setEnvironmentOpen(true)}>
        <Settings2 size={14} /><span>{environmentLabel}</span>
      </button>
      <span className="text-meta text-ink-muted runnable-execution-mode">{t(disconnected ? 'runnable.disconnected' : remote ? 'runnable.sharedKernel' : kind === 'notebook-cell' ? 'runnable.sharedCanvas' : 'runnable.independentProcess')}</span>
    </div>
    {environmentOpen && <RunnableEnvironmentPanel nodeId={id} kind={kind} environment={environment} locked={!!task} onClose={() => setEnvironmentOpen(false)} />}
    <div ref={panesRef} className="runnable-panes" inert={environmentOpen}>
      <div ref={editorRef} onBlur={edit.onBlur} className="runnable-source-pane" style={{ flexGrow: ratio }} id={`${domId}-source`}>
        {sourceEdit && editable && !editing && <details className="runnable-source-diff" data-runnable-diff data-export-omit="edit">
          <summary data-type-surface="material-control" data-node-control className="text-control text-ink-muted">{t('runnable.agentChanges')}</summary>
          <pre className="runnable-code text-body" tabIndex={0}>{sourceEdit.lines.map((line, index) => <span key={index}
            className={line.startsWith('+') ? 'activity-diff-add' : line.startsWith('-') ? 'activity-diff-remove' : 'text-ink-muted'}>{line}{'\n'}</span>)}</pre>
        </details>}
        <RunnableCodeEditor source={source} onChange={value => useUiStore.getState().setDraft(draftKey, value, true)}
          readOnly={!editing} language={kind === 'cli' ? 'shell' : 'python'} onSave={save}
          pythonPath={environment?.type === 'local' ? environment.pythonPath : undefined}
          languageContext={remote ? 'remote' : 'local'} projectKey={project ?? undefined} documentId={id}
          ariaLabel={t(kind === 'cli' ? 'runnable.command' : 'runnable.code')} />
      </div>
      {!fitted && <div ref={dividerRef} data-type-surface="material-control" data-node-control className="runnable-divider nodrag nopan nowheel" data-runnable-divider data-cursor="resize-height"
        role="separator" tabIndex={editable ? 0 : -1} aria-orientation="horizontal" aria-label={t('runnable.resize')}
        aria-controls={`${domId}-source ${domId}-output`} aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(ratio * 100)}
        aria-disabled={!editable || undefined} aria-valuetext={fmt(t('runnable.resizeValue'), { code: Math.round(ratio * 100), output: Math.round((1 - ratio) * 100) })}
        onPointerDown={event => {
          if (!editable || event.button !== 0) return;
          event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, startY: event.clientY, startRatio: ratio, ratio }; setPreviewRatio(ratio);
        }} onPointerMove={moveDivider} onPointerUp={event => { moveDivider(event); endDivider(event, true); }}
        onPointerCancel={event => endDivider(event, false)} onLostPointerCapture={event => endDivider(event, false)}
        onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if (editable) setRunnableSourceRatio(id, .62); }}
        onKeyDown={event => {
          if (!editable || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); cancelDrag(); return; }
          const step = event.shiftKey ? .1 : .02;
          const next = event.key === 'ArrowUp' ? ratio - step : event.key === 'ArrowDown' ? ratio + step : event.key === 'Home' ? .15 : event.key === 'End' ? .85 : undefined;
          if (next === undefined || drag.current) return;
          event.preventDefault(); event.stopPropagation(); setRunnableSourceRatio(id, next);
        }} />}
      <section className="runnable-output-pane" style={{ flexGrow: 1 - ratio }} id={`${domId}-output`}>
        <div data-type-surface="material-control" data-node-control className="runnable-output-heading">
          <span className="text-control font-medium">{t('runnable.output')}</span>
          <span className={`text-meta ${status === 'error' || status === 'timeout' ? 'text-danger' : 'text-ink-muted'}`}
            role="status" data-runnable-status={status ?? 'idle'} data-notebook-phase={phase}>
            {live && status !== 'unknown' && <Loader2 size={13} className="inline animate-spin me-1" />}
            {phase ? t(`runnable.notebookPhase.${phase}`)
              : status === 'error' && shown?.exitCode != null ? fmt(t('runnable.exitCode'), { code: shown.exitCode })
              : status ? t(`runnable.${status}`) : t('runnable.notRun')}
          </span>
          {!!data.runHistory?.length && <label className="runnable-history text-meta">
            <History size={13} /><select data-editor="field" aria-label={t('runnable.history')} value={historyRun} onChange={event => setHistoryRun(event.target.value)}>
              <option value="latest">{t('runnable.latestRun')}</option>
              {data.runHistory.map(record => <option key={record.runId ?? record.ranAt} value={record.runId ?? record.ranAt}>{new Date(record.ranAt).toLocaleString(dateLocale)} · {t(`runnable.${record.status}`)}</option>)}
            </select>
          </label>}
        </div>
        {(stale || environmentChanged) && <p data-type-surface="material-control" data-node-control className="text-meta text-warning runnable-output-notice" data-runnable-stale>{t(environmentChanged ? 'runnable.environmentStale' : 'runnable.stale')}</p>}
        {status === 'unknown' && <p data-type-surface="material-control" data-node-control className="text-meta text-warning runnable-output-notice">{t(result?.observationDismissed && !live ? 'runnable.trackingEndedHint' : 'runnable.unknownHint')}</p>}
        {shown?.outputTruncated && <p data-type-surface="material-control" data-node-control className="text-meta text-warning runnable-output-notice">{t('runnable.outputTruncatedHint')}</p>}
        {shown?.outputIncomplete && <p data-type-surface="material-control" data-node-control className="text-meta text-warning runnable-output-notice">{t('runnable.outputIncompleteHint')}</p>}
        {shown?.kernelGeneration !== undefined && <p data-type-surface="material-control" data-node-control className="text-meta text-ink-muted runnable-output-notice">{fmt(t('runnable.generation'), { n: shown.kernelGeneration })}</p>}
        <div className="runnable-output-scroll nodrag nopan nowheel" data-cursor="text" data-runnable-output tabIndex={0}
          onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
          {remote && !environmentChanged && historyRun === 'latest' && (shown?.reason || status === 'unknown') &&
            <div data-type-surface="material-control" data-node-control className="runnable-output-notice">
              {shown?.reason && <p className="text-control text-danger">{t(`runnable.serverError.${shown.reason}`)}</p>}
              {editable && local && <button type="button" data-button="quiet" data-runnable-repair
                onClick={() => setEnvironmentOpen(true)}>{t('runnable.checkConnection')}</button>}
            </div>}
          {shown?.notebookError && <p data-type-surface="material-control" data-node-control className="text-control text-danger runnable-output-notice"
            data-notebook-error={shown.notebookError}>{t(`runnable.notebookError.${shown.notebookError}`)}</p>}
          {!phase && <RunnableOutput output={shown?.outputs} fallback={output} />}
        </div>
        {shown?.cwd && <p data-type-surface="material-control" data-node-control className="runnable-run-directory text-meta text-ink-faint" data-tooltip={shown.cwd} data-tooltip-overflow>{shown.cwd}</p>}
      </section>
    </div>
    {editable && <div ref={actionsRef} data-type-surface="material-control" data-node-control className="runnable-workspace-footer" data-export-omit="edit" inert={environmentOpen}>
      <div className="runnable-actions" data-action-group="tool">
        {editing ? <div className="editor-actions max-w-full">
          <button type="button" data-editor-action="cancel" onClick={cancelEdit}>{t('common.cancel')}</button>
          <button type="button" data-editor-action="save" data-runnable-save onClick={save}>{t('common.save')}</button>
        </div> : <button type="button" ref={editButton} data-runnable-edit onClick={() => onEditingChange(true)} data-button="quiet">
          <Pencil size={14} />{t(draft !== undefined ? 'edit.resumeDraft' : 'runnable.edit')}
        </button>}
        {task?.status === 'unknown' && <button type="button" data-button="quiet" data-runnable-dismiss-observation
          onClick={() => { void (async () => {
            if (project && await confirmDialog({ title: t('runnable.endTracking'), message: t('runnable.endTrackingConfirm'),
              confirmLabel: t('runnable.endTracking'), danger: true })) dismissRunnableObservation(project, id);
          })(); }}>{t('runnable.endTracking')}</button>}
        {task ? <button type="button" data-runnable-interrupt data-button="primary" className="ms-auto"
          disabled={interrupting || task.status === 'interrupting'} onClick={() => { void stop(); }}>
          <Square size={13} />{t(preparing ? 'runnable.cancelPreparing' : task.status === 'queued' ? 'runnable.cancelQueued' : 'runnable.stop')}
        </button> : <button type="button" data-runnable-run data-button="primary" className="ms-auto"
          disabled={!source.trim() || !local || !project} onClick={run}><Play size={14} />{t(disconnected ? 'runnable.reconnectServer' : editing ? 'runnable.saveRun' : 'runnable.run')}</button>}
      </div>
      <p className="runnable-hint text-meta text-ink-muted">{t(local === false ? 'runnable.localOnly' : remote ? 'runnable.remoteExecutionHint'
        : kind === 'notebook-cell' ? 'runnable.cellHint' : kind === 'cli' ? 'runnable.cliHint' : 'runnable.workspaceHint')}</p>
    </div>}
  </div>;
}
