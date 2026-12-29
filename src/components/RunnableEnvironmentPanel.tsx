import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useT } from '../i18n';
import type { RunnableEnvironment, RunnableKind } from '../types';
import {
  markRunnableDisconnected, runnableNamespace, runnableRequest, RunnableRequestError,
  setRunnableEnvironment, validateLocalPython,
} from '../lib/runnable-node';
import { useProjects } from '../store/projects';
import { confirmDialog, toast } from '../lib/ui-store';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

interface Kernel { id: string; name: string; state?: string; path?: string }
interface Connection {
  connectionId: string;
  baseUrl: string;
  kernelspecs: { name: string; displayName: string; language: string }[];
  kernels: Kernel[];
}
interface Environments {
  local?: { pythonPath?: string; version?: string; available: boolean; error?: string };
  connections: { id: string; baseUrl: string }[];
}

const pythonSpecs = (server: Connection) => server.kernelspecs.filter(spec => /^python\d*$/i.test(spec.language));
const sessionLabel = (kernel: Kernel) => [kernel.path, kernel.name, kernel.id.slice(0, 8)].filter(Boolean).join(' · ');
const unavailable = (state?: string) => state === 'busy' || state === 'dead' || state === 'restarting' || state === 'autorestarting';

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
  const previous = environment?.type === 'jupyter' ? environment : undefined;
  const [baseUrl, setBaseUrl] = useState(previous?.baseUrl ?? '');
  const [token, setToken] = useState('');
  const [info, setInfo] = useState<Environments>();
  const [connection, setConnection] = useState<Connection>();
  const [showAddress, setShowAddress] = useState(!previous);
  const [selection, setSelection] = useState('');
  const [newSpec, setNewSpec] = useState<string | null>(null);
  const [pending, setPending] = useState<'connect' | 'attach' | 'create' | 'settings'>();
  const [error, setError] = useState('');
  const busy = !!pending;
  const bound = previous && info?.connections.find(item => item.id === previous.connectionId && item.baseUrl === previous.baseUrl);
  const current = connection?.connectionId ?? (!showAddress && bound?.id);
  const sameServer = !!previous && previous.baseUrl === connection?.baseUrl;
  const selected = connection?.kernels.find(kernel => 'existing:' + kernel.id === selection);
  const creating = newSpec !== null;
  const canRestart = previous
    ? mode === 'jupyter' && current === previous.connectionId && !creating && (!connection || selected?.id === previous.kernelId)
    : mode === 'local' && pythonPath.trim() === probedPath;
  const currentCanvas = () => mounted.current && canvasId === useProjects.getState().activeId;
  useDismissableLayer({ open: true, refs: [ref], onDismiss: onClose, dismissOnOutside: false, restoreFocus: true });
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const request = mode === 'jupyter' ? { op: 'connections' } : { op: 'environments', pythonPath: probedPath || undefined };
    void runnableRequest<Environments>(request, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setInfo(result);
      if (previous && !result.connections.some(item => item.id === previous.connectionId)) markRunnableDisconnected(previous.connectionId);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason.message || reason));
    });
    return () => { mounted.current = false; controller.abort(); };
  }, [mode, probedPath, previous]);

  const editAddress = () => {
    setConnection(undefined); setSelection(''); setNewSpec(null); setShowAddress(true); setError(''); setToken('');
  };
  const action = async (stage: NonNullable<typeof pending>, callback: () => Promise<void>) => {
    if (busy) return;
    setPending(stage); setError('');
    try { await callback(); }
    catch (reason) {
      if (!currentCanvas()) return;
      const code = reason instanceof RunnableRequestError ? reason.reason : undefined;
      if (code === 'auth' || code === 'expired') {
        if (current && code === 'expired') markRunnableDisconnected(current);
        editAddress();
      }
      if (code === 'missing') setSelection('');
      setError(code ? t(`runnable.serverError.${code}`) : reason instanceof Error ? reason.message : t('runnable.failedRequest'));
    } finally { setPending(undefined); }
  };
  const chooseConnection = (value: Connection, preferId?: string) => {
    if (!currentCanvas()) return;
    setToken(''); setShowAddress(false); setNewSpec(null); setConnection(value); setBaseUrl(value.baseUrl);
    setInfo(old => ({ ...old, connections: [...(old?.connections ?? []).filter(item => item.id !== value.connectionId),
      { id: value.connectionId, baseUrl: value.baseUrl }] }));
    const wanted = preferId ?? (previous?.baseUrl === value.baseUrl ? previous.kernelId : undefined);
    const found = value.kernels.find(kernel => kernel.id === wanted && kernel.state !== 'dead');
    setSelection(found ? 'existing:' + found.id : '');
    if (wanted && !found) setError(t('runnable.serverError.missing'));
    return found;
  };
  const attach = async (server: Connection, id: string, justCreated = false) => {
    if (!currentCanvas()) return;
    setPending('attach');
    const probe = () => runnableRequest<{ kernel: Kernel }>({ op: 'kernelAttach', connectionId: server.connectionId, kernelId: id });
    // The create response often arrives before the process becomes idle.
    // Repeat only the read-only probe, never a create or an execution.
    const deadline = Date.now() + 10000;
    let kernel: Kernel;
    for (;;) {
      try { kernel = (await probe()).kernel; break; }
      catch (reason) {
        if (!justCreated || !(reason instanceof RunnableRequestError) || reason.reason !== 'not-ready'
          || Date.now() >= deadline) throw reason;
        await new Promise(resolve => setTimeout(resolve, 650));
        if (!currentCanvas()) return;
      }
    }
    if (!currentCanvas()) return;
    if (kernel.id !== id || kernel.state !== 'idle') throw new Error(t('runnable.serverError.not-ready'));
    const original = previous?.kernelId === id && previous.connectionId === server.connectionId;
    if (!original && (locked || !setRunnableEnvironment(nodeId, { type: 'jupyter', connectionId: server.connectionId,
      kernelId: id, kernelName: kernel.name, baseUrl: server.baseUrl }))) return;
    toast('success', t(locked ? 'runnable.trackingRestored' : 'runnable.sessionReady'));
    onClose();
  };
  const list = (connectionId: string, reconnect = false) => action('connect', async () => {
    const server = await runnableRequest<Connection>({ op: 'kernels', connectionId });
    const found = chooseConnection(server, connectionId === connection?.connectionId ? selected?.id : undefined);
    if (reconnect && found && found.id === previous?.kernelId && server.baseUrl === previous.baseUrl && !unavailable(found.state)) {
      await attach(server, found.id);
    }
  });
  const apply = () => action(creating ? 'create' : mode === 'local' ? 'settings' : 'attach', async () => {
    if (locked) return;
    if (mode === 'local') {
      await validateLocalPython(pythonPath.trim());
      if (currentCanvas() && setRunnableEnvironment(nodeId, { type: 'local', pythonPath: pythonPath.trim() || undefined })) onClose();
      return;
    }
    if (!connection) return;
    if (!creating) {
      if (selected && !unavailable(selected.state)) await attach(connection, selected.id);
      return;
    }
    if (!pythonSpecs(connection).some(spec => spec.name === newSpec)) return;
    // Never retry creation after a timeout. Refreshing the list lets the
    // user find a process that started before its response was lost.
    setNewSpec(null); setSelection('');
    let created: Kernel;
    try {
      const result = await runnableRequest<{ kernel: Kernel }>({ op: 'kernelStart', connectionId: connection.connectionId, kernelName: newSpec });
      created = result.kernel;
    } catch (reason) {
      if (reason instanceof RunnableRequestError && reason.definitiveRejection) throw reason;
      throw new Error(t('runnable.creationUnknown'));
    }
    chooseConnection({ ...connection, kernels: [...connection.kernels, created] }, created.id);
    await attach(connection, created.id, true);
  });
  const disconnect = () => action('settings', async () => {
    if (!current || !await confirmDialog({ title: t('runnable.disconnect'), message: t('runnable.disconnectConfirm'),
      confirmLabel: t('runnable.disconnect'), danger: true })) return;
    await runnableRequest({ op: 'disconnect', connectionId: current });
    markRunnableDisconnected(current);
    setInfo(old => ({ ...old, connections: (old?.connections ?? []).filter(item => item.id !== current) }));
    editAddress();
    toast('info', t('runnable.disconnectedHint'));
  });
  const restart = () => action('settings', async () => {
    if (!canRestart || !await confirmDialog({ title: t('runnable.restart'), message: t('runnable.restartConfirm'),
      confirmLabel: t('runnable.restart'), danger: true })) return;
    await runnableRequest(previous ? { op: 'kernelRestart', connectionId: previous.connectionId, kernelId: previous.kernelId }
      : { op: 'kernelRestart', namespace: runnableNamespace(), canvasId, pythonPath: environment?.type === 'local' ? environment.pythonPath : undefined });
    if (currentCanvas()) onClose();
  });
  const setAddress = (input: string) => {
    setToken(''); setError('');
    try {
      const url = new URL(input.trim());
      if (url.username || url.password) {
        setBaseUrl(''); setError(t('runnable.noPasswordUrl')); return;
      }
      if (url.search || url.hash) {
        setToken(url.searchParams.get('token') || '');
        url.search = ''; url.hash = ''; setBaseUrl(url.href); return;
      }
    } catch { /* An address in progress need not be a complete URL yet. */ }
    setBaseUrl(input);
  };
  const stateLabel = (state?: string) => t(state === 'idle' ? 'runnable.sessionIdle' : state === 'busy' ? 'runnable.sessionBusy'
    : state === 'dead' ? 'runnable.sessionGone' : state === 'starting' || state === 'restarting' || state === 'autorestarting'
      ? 'runnable.sessionStarting' : 'runnable.sessionUnknown');
  const checking = pending === 'create' ? t('runnable.creatingSession') : pending === 'attach' ? t('runnable.checkingSession')
    : pending === 'connect' ? t('runnable.connectingServer') : t('runnable.checking');
  const showBound = !showAddress && !!bound && !connection;
  const reconnecting = mode === 'jupyter' && showBound;
  const connecting = mode === 'jupyter' && !connection && !showBound;
  const canApply = locked
    ? canRestart && !!selected && !unavailable(selected.state)
    : mode === 'local' || (creating ? !!newSpec : !!selected && !unavailable(selected.state));
  const confirm = () => {
    if (reconnecting && previous) return list(previous.connectionId, true);
    if (locked && canRestart && connection && selected) return action('attach', () => attach(connection, selected.id));
    if (!connecting) return apply();
    return action('connect', async () => {
      const server = await runnableRequest<Connection>({ op: 'connect', baseUrl: baseUrl.trim(), token: token.trim() });
      chooseConnection(server);
    });
  };

  return <div ref={ref} data-type-surface="material-control" data-node-control className="runnable-environment-panel nodrag nopan nowheel" data-runnable-environment-panel
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <div className="runnable-panel-heading">
      <h3 className="text-section">{t('runnable.environment')}</h3>
      <button type="button" onClick={onClose} aria-label={t('common.close')} data-button="quiet" data-icon-only><X size={16} /></button>
    </div>
    <div className="runnable-environment-body">
      <label className="runnable-field text-control">
        <span>{t('runnable.executionTarget')}</span>
        <select data-editor="field" value={mode} disabled={busy || locked} onChange={event => {
          setMode(event.target.value as 'local' | 'jupyter'); setError(''); setToken(''); setNewSpec(null);
        }}>
          <option value="local">{t(kind === 'notebook-cell' ? 'runnable.managedNotebook' : 'runnable.localEnvironment')}</option>
          <option value="jupyter">{t('runnable.remoteKernel')}</option>
        </select>
      </label>
      {mode === 'local' ? <>
        <label className="runnable-field text-control">
          <span>{t('runnable.pythonPath')}</span>
          <input data-editor="field" data-runnable-local-python value={pythonPath} disabled={busy}
            autoComplete="off" spellCheck={false} placeholder={info?.local?.pythonPath || t('runnable.systemPython')}
            onChange={event => setPythonPath(event.target.value)} />
        </label>
        {info?.local?.version && pythonPath.trim() === probedPath && <p className="text-control text-ink-muted">{info.local.version}</p>}
        <p className="text-control text-ink-muted">{t(kind === 'notebook-cell' ? 'runnable.notebookPythonHint' : 'runnable.pythonPathHint')}</p>
      </> : !info && previous && !error ? <p role="status" className="text-control text-ink-muted">{t('runnable.checking')}</p>
        : showBound || connection ? <>
          <div className="runnable-session-row">
            <div className="runnable-session-address text-control">
              <span className="text-ink-muted">{t('runnable.serverUrl')}</span>
              <p className="font-medium">{connection?.baseUrl ?? bound?.baseUrl}</p>
            </div>
            {!locked && <button type="button" data-button="quiet" disabled={busy} onClick={editAddress}>{t('runnable.changeServer')}</button>}
          </div>
          {showBound && previous && <div className="runnable-session-choice">
            <p className="text-control text-ink-muted">{t('runnable.lastSession')}</p>
            <p className="text-control font-medium">{previous.kernelName || 'Python'} · {previous.kernelId.slice(0, 8)}</p>
            <p className="text-control text-ink-muted">{t('runnable.wakeHint')}</p>
            {!locked && <button type="button" data-button="quiet" disabled={busy} data-runnable-choose-session
              onClick={() => { void list(previous.connectionId); }}>{t('runnable.chooseAnother')}</button>}
          </div>}
          {connection && <>
            <div className="runnable-session-row">
              <span className="text-control font-medium">{t(creating ? 'runnable.freshSession' : 'runnable.existingKernels')}</span>
              {!creating && <button type="button" data-button="quiet" data-runnable-refresh disabled={busy}
                onClick={() => { void list(connection.connectionId); }}><RefreshCw size={14} />{t('runnable.refreshSessions')}</button>}
            </div>
            {creating ? <>
              <label className="runnable-field text-control">
                <span>{t('runnable.serverPython')}</span>
                <select data-editor="field" data-runnable-kernel-spec value={newSpec ?? ''} disabled={busy} onChange={event => setNewSpec(event.target.value)}>
                  {pythonSpecs(connection).map(spec => <option key={spec.name} value={spec.name}>{spec.displayName || spec.name}</option>)}
                </select>
              </label>
              <p className="text-control text-ink-muted">{t('runnable.freshHint')}</p>
              <button type="button" data-button="quiet" disabled={busy} onClick={() => { setNewSpec(null); setError(''); }}>{t('runnable.backToSessions')}</button>
            </> : <>
              <label className="runnable-field text-control">
                <select data-editor="field" aria-label={t('runnable.kernel')} data-runnable-kernel disabled={busy || locked || !connection.kernels.length}
                  value={selection} onChange={event => { setSelection(event.target.value); setError(''); }}>
                  <option value="">{t(connection.kernels.length ? 'runnable.chooseKernel' : 'runnable.noSessions')}</option>
                  {connection.kernels.map(kernel => <option key={kernel.id} value={'existing:' + kernel.id} disabled={kernel.state === 'dead'}>
                    {sameServer && previous?.kernelId === kernel.id ? t('runnable.lastSession') + ' · ' : ''}{sessionLabel(kernel)} · {stateLabel(kernel.state)}
                  </option>)}
                </select>
              </label>
              <p className="text-control text-ink-muted">{t(!connection.kernels.length ? 'runnable.noSessionsHint'
                : selected?.state === 'busy' ? 'runnable.serverError.busy' : unavailable(selected?.state) ? 'runnable.serverError.not-ready' : 'runnable.remoteHint')}</p>
              {!locked && (pythonSpecs(connection).length ? <button type="button" data-button="quiet" disabled={busy} data-runnable-new-session
                onClick={() => { setNewSpec(pythonSpecs(connection)[0].name); setError(''); }}>{t('runnable.newKernel')}</button>
                : <p className="text-meta text-ink-muted">{t('runnable.noPythonSpecs')}</p>)}
            </>}
          </>}
        </> : <>
          {!!info?.connections.length && !locked && <label className="runnable-field text-control">
            <span>{t('runnable.savedConnections')}</span>
            <select data-editor="field" disabled={busy} value="" onChange={event => {
              if (event.target.value) { setToken(''); void list(event.target.value); }
            }}>
              <option value="">{t('runnable.chooseConnection')}</option>
              {info.connections.map(item => <option key={item.id} value={item.id}>{item.baseUrl}</option>)}
            </select>
          </label>}
          {previous && !bound && <p className="text-control text-ink-muted">{t('runnable.serverError.expired')}</p>}
          <label className="runnable-field text-control">
            <span>{t('runnable.serverUrl')}</span>
            <input data-editor="field" data-runnable-jupyter-url value={baseUrl} disabled={busy} type="url" autoComplete="off"
              placeholder="https://host.example/" onChange={event => setAddress(event.target.value)} />
          </label>
          <label className="runnable-field text-control">
            <span>{t('runnable.serverToken')}</span>
            <input data-editor="field" data-runnable-jupyter-token value={token} disabled={busy} type="password" autoComplete="new-password"
              onChange={event => { setToken(event.target.value); setError(''); }} />
          </label>
          <p className="text-control text-ink-muted">{t('runnable.tokenHint')}</p>
        </>}
      {(canRestart && (mode === 'jupyter' || kind === 'notebook-cell') || current && mode === 'jupyter' && !creating) &&
        <div className="runnable-session-tools">
          {canRestart && <button type="button" data-button="quiet" disabled={busy} data-runnable-restart
            onClick={() => { void restart(); }}><RotateCcw size={14} />{t('runnable.restart')}</button>}
          {mode === 'jupyter' && current && !locked && <button type="button" data-button="quiet" disabled={busy} data-runnable-disconnect
            onClick={() => { void disconnect(); }}>{t('runnable.disconnect')}</button>}
        </div>}
    </div>
    {error && <p role="alert" className="editor-error">{error}</p>}
    {busy && <p className="text-meta text-ink-muted" role="status">{checking}</p>}
    <div className="editor-actions">
      <button type="button" data-editor-action="cancel" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save" aria-busy={busy || undefined}
        data-runnable-reconnect={reconnecting || undefined} data-runnable-connect={connecting || undefined}
        data-runnable-environment-save={!connecting && !reconnecting || undefined}
        disabled={busy || (connecting ? !baseUrl.trim() || (!info && !!previous && !error) : !reconnecting && !canApply)}
        onClick={() => { void confirm(); }}>
        <span data-button-label>{t(reconnecting ? 'runnable.reconnect' : connecting ? 'runnable.connect'
          : mode === 'local' ? 'runnable.applyEnvironment' : creating ? 'runnable.startKernel' : 'runnable.useSession')}</span>
        {busy && <Loader2 size={16} aria-hidden data-button-progress className="motion-safe:animate-spin" />}
      </button>
    </div>
  </div>;
}
