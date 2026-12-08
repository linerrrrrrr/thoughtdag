import { useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, X } from 'lucide-react';
import { useT } from '../i18n';
import type { RunnableEnvironment, RunnableKind } from '../types';
import { runnableNamespace, runnableRequest, setRunnableEnvironment } from '../lib/runnable-node';
import { useProjects } from '../store/projects';
import { confirmDialog } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

interface Kernel { id: string; name: string; state?: string; owned?: boolean; generation?: number }
interface Connection {
  connectionId: string;
  baseUrl: string;
  kernelspecs: { name: string; displayName: string; language: string }[];
  kernels: Kernel[];
}
interface Environments {
  local: { pythonPath?: string; version?: string; available: boolean; error?: string };
  connections: { id: string; baseUrl: string }[];
}

/** Configuration is an explicit transaction. In particular a password field
 * never becomes canvas data or a cached draft, and blur never connects. */
export default function RunnableEnvironmentPanel({ nodeId, kind, environment, locked = false, onClose }: {
  nodeId: string; kind: RunnableKind; environment?: RunnableEnvironment; locked?: boolean; onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const canvasId = useProjects(state => state.activeId);
  const [mode, setMode] = useState(environment?.type ?? 'local');
  const [probedPath] = useState(environment?.type === 'local' ? environment.pythonPath ?? '' : '');
  const [pythonPath, setPythonPath] = useState(probedPath);
  const [baseUrl, setBaseUrl] = useState(environment?.type === 'jupyter' ? environment.baseUrl ?? '' : '');
  const [token, setToken] = useState('');
  const [info, setInfo] = useState<Environments>();
  const [connection, setConnection] = useState<Connection>();
  const [selection, setSelection] = useState(environment?.type === 'jupyter' ? 'existing:' + environment.kernelId : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const restartMatches = environment?.type === 'jupyter'
    ? mode === 'jupyter' && baseUrl === (environment.baseUrl ?? '') && !token
      && (!connection || connection.connectionId === environment.connectionId) && selection === 'existing:' + environment.kernelId
    : mode === 'local' && pythonPath.trim() === (environment?.pythonPath ?? '');
  useDismissableLayer({ open: true, refs: [ref], onDismiss: onClose, dismissOnOutside: false, restoreFocus: true });
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void runnableRequest<Environments>({ op: 'environments', pythonPath: probedPath || undefined }, controller.signal).then(setInfo).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason.message || reason));
    });
    return () => { mounted.current = false; controller.abort(); };
  }, [probedPath]);
  const action = async (callback: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await callback(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('runnable.failedRequest')); }
    finally { setBusy(false); }
  };
  const chooseConnection = (value: Connection) => {
    setConnection(value);
    setBaseUrl(value.baseUrl);
    const existing = environment?.type === 'jupyter' && value.kernels.find(kernel => kernel.id === environment.kernelId);
    setSelection(existing ? 'existing:' + existing.id : value.kernels[0] ? 'existing:' + value.kernels[0].id
      : value.kernelspecs[0] ? 'new:' + value.kernelspecs[0].name : '');
  };
  const apply = () => action(async () => {
    if (locked) return;
    if (mode === 'local') {
      const checked = await runnableRequest<Environments>({ op: 'environments', pythonPath: pythonPath.trim() || undefined });
      if (!checked.local.available) throw new Error(checked.local.error || t('runnable.environmentUnavailable'));
      if (mounted.current && canvasId === useProjects.getState().activeId && setRunnableEnvironment(nodeId, { type: 'local', pythonPath: pythonPath.trim() || undefined })) onClose();
      return;
    }
    if (!connection || !selection) return;
    let kernel: Kernel | undefined;
    if (selection.startsWith('new:')) {
      const created = await runnableRequest<{ kernel: Kernel }>({ op: 'kernelStart', connectionId: connection.connectionId, kernelName: selection.slice(4) });
      kernel = created.kernel;
    } else kernel = connection.kernels.find(item => item.id === selection.slice(9));
    if (!kernel) throw new Error(t('runnable.environmentUnavailable'));
    if (mounted.current && canvasId === useProjects.getState().activeId && setRunnableEnvironment(nodeId, { type: 'jupyter', connectionId: connection.connectionId,
      kernelId: kernel.id, kernelName: kernel.name, baseUrl: connection.baseUrl })) onClose();
  });

  return <div ref={ref} className="runnable-environment-panel nodrag nopan nowheel" data-runnable-environment-panel
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <div className="runnable-panel-heading">
      <h3 className="text-section">{t('runnable.environment')}</h3>
      <button type="button" onClick={onClose} disabled={busy} aria-label={t('common.close')} className="runnable-icon-button"><X size={16} /></button>
    </div>
    <label className="runnable-field text-control">
      <span>{t('runnable.executionTarget')}</span>
      <select data-editor="field" value={mode} disabled={busy} onChange={event => { setMode(event.target.value as 'local' | 'jupyter'); setError(''); }}>
        <option value="local">{t('runnable.localEnvironment')}</option>
        <option value="jupyter">{t('runnable.remoteKernel')}</option>
      </select>
    </label>
    {mode === 'local' ? <>
      <label className="runnable-field text-control">
        <span>{t('runnable.pythonPath')}</span>
        <input data-editor="field" data-runnable-local-python value={pythonPath} disabled={busy}
          autoComplete="off" spellCheck={false} placeholder={info?.local.pythonPath || t('runnable.systemPython')}
          onChange={event => setPythonPath(event.target.value)} />
      </label>
      {info?.local.version && pythonPath.trim() === probedPath && <p className="text-control text-ink-muted">{info.local.version}</p>}
      <p className="text-control text-ink-muted">{t('runnable.pythonPathHint')}</p>
      {kind === 'notebook-cell' && <button type="button" className="runnable-button" disabled={busy || !restartMatches} data-runnable-restart
        onClick={() => { void action(async () => {
          if (!await confirmDialog({ title: t('runnable.restart'), message: t('runnable.restartConfirm'), confirmLabel: t('runnable.restart'), danger: true })) return;
          await runnableRequest({ op: 'kernelRestart', namespace: runnableNamespace(), canvasId,
            pythonPath: environment?.type === 'local' ? environment.pythonPath : undefined });
          onClose();
        }); }}><RotateCcw size={14} />{t('runnable.restart')}</button>}
    </> : <>
      {!!info?.connections.length && <label className="runnable-field text-control">
        <span>{t('runnable.savedConnections')}</span>
        <select data-editor="field" disabled={busy} value={connection?.connectionId || ''}
          onChange={event => { if (event.target.value) void action(async () => chooseConnection(await runnableRequest<Connection>({ op: 'kernels', connectionId: event.target.value }))); }}>
          <option value="">{t('runnable.chooseConnection')}</option>
          {info.connections.map(item => <option key={item.id} value={item.id}>{item.baseUrl}</option>)}
        </select>
      </label>}
      <label className="runnable-field text-control">
        <span>{t('runnable.serverUrl')}</span>
        <input data-editor="field" data-runnable-jupyter-url value={baseUrl} disabled={busy} type="url" autoComplete="off"
          placeholder="https://host.example/" onChange={event => { setBaseUrl(event.target.value); setConnection(undefined); }} />
      </label>
      <label className="runnable-field text-control">
        <span>{t('runnable.serverToken')}</span>
        <input data-editor="field" data-runnable-jupyter-token value={token} disabled={busy} type="password" autoComplete="new-password"
          onChange={event => setToken(event.target.value)} />
      </label>
      <p className="text-control text-ink-muted">{t('runnable.tokenHint')}</p>
      <button type="button" data-runnable-connect className="runnable-button" disabled={busy || !baseUrl.trim()}
        onClick={() => { void action(async () => {
          const value = await runnableRequest<Connection>({ op: 'connect', baseUrl: baseUrl.trim(), token });
          setToken(''); chooseConnection(value);
        }); }}>{t('runnable.connect')}</button>
      {connection && <label className="runnable-field text-control">
        <span>{t('runnable.kernel')}</span>
        <select data-editor="field" data-runnable-kernel disabled={busy} value={selection} onChange={event => setSelection(event.target.value)}>
          <option value="">{t('runnable.chooseKernel')}</option>
          {!!connection.kernels.length && <optgroup label={t('runnable.existingKernels')}>
            {connection.kernels.map(kernel => <option key={kernel.id} value={'existing:' + kernel.id}>
              {kernel.name + ' · ' + kernel.id.slice(0, 8) + (kernel.state ? ' · ' + kernel.state : '')}
            </option>)}
          </optgroup>}
          {!!connection.kernelspecs.length && <optgroup label={t('runnable.newKernel')}>
            {connection.kernelspecs.map(kernel => <option key={kernel.name} value={'new:' + kernel.name}>{kernel.displayName || kernel.name}</option>)}
          </optgroup>}
        </select>
      </label>}
      <p className="text-control text-ink-muted">{t('runnable.remoteHint')}</p>
      {environment?.type === 'jupyter' && <button type="button" className="runnable-button" disabled={busy || !restartMatches}
        data-runnable-restart onClick={() => { void action(async () => {
          if (!await confirmDialog({ title: t('runnable.restart'), message: t('runnable.restartConfirm'), confirmLabel: t('runnable.restart'), danger: true })) return;
          await runnableRequest({ op: 'kernelRestart', connectionId: environment.connectionId, kernelId: environment.kernelId });
          onClose();
        }); }}><RotateCcw size={14} />{t('runnable.restart')}</button>}
    </>}
    {!restartMatches && (environment?.type === 'jupyter' || kind === 'notebook-cell') && <p className="text-meta text-ink-muted">{t('runnable.restartPendingHint')}</p>}
    {error && <p role="alert" className="editor-error">{error}</p>}
    <div className="editor-actions">
      <button type="button" data-editor-action="cancel" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save" data-runnable-environment-save disabled={busy || locked || mode === 'jupyter' && (!connection || !selection)}
        onClick={() => { void apply(); }}>
        {busy && <Loader2 size={14} className="animate-spin" />}{t(mode === 'jupyter' && selection.startsWith('new:') ? 'runnable.startKernel' : 'runnable.applyEnvironment')}
      </button>
    </div>
  </div>;
}
